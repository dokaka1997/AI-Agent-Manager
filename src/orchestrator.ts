import fs from "fs-extra";
import path from "node:path";
import { nanoid } from "nanoid";
import { loadProjectsConfig } from "./config.js";
import { GitWorker } from "./workers/gitWorker.js";
import { runAgent } from "./workers/agentWorker.js";
import { renderTemplate } from "./utils/template.js";
import { extractJsonBlock } from "./utils/json.js";
import { runShell, commandExists } from "./utils/shell.js";
import { RunLogger } from "./utils/logger.js";
import type { PlanOutput, PlannedTask, ReviewOutput } from "./types/task.js";

const MAX_REVIEW_LOOPS = 3;

async function readPrompt(name: string): Promise<string> {
  return fs.readFile(path.join("prompts", name), "utf8");
}

export async function doctor(projectName: string): Promise<void> {
  const config = await loadProjectsConfig();
  const project = config.projects[projectName];
  if (!project) {
    throw new Error(`Unknown project: ${projectName}`);
  }

  const git = new GitWorker();

  console.log(`Project: ${projectName}`);
  console.log(`Repo: ${project.repoPath}`);
  console.log(`Main branch: ${project.mainBranch}`);

  await git.ensureGitRepo(project.repoPath);
  console.log("Git repo: OK");

  await git.ensureCleanWorktree(project.repoPath);
  console.log("Git status: clean");

  console.log(`claude command: ${(await commandExists("claude")) ? "OK" : "NOT FOUND"}`);
  console.log(`codex command: ${(await commandExists("codex")) ? "OK" : "NOT FOUND"}`);

  if (project.testCommand) {
    console.log(`Test command: ${project.testCommand}`);
  }
}

export async function run(projectName: string, userRequirement: string): Promise<void> {
  const config = await loadProjectsConfig();
  const project = config.projects[projectName];

  if (!project) {
    throw new Error(`Unknown project: ${projectName}`);
  }

  const runId = `${new Date().toISOString().replace(/[:.]/g, "-")}-${nanoid(6)}`;
  const runDir = path.join("runs", runId);
  const logger = new RunLogger(runDir);
  const git = new GitWorker();

  logger.info(`Starting run ${runId}`);
  logger.info(`Project: ${projectName}`);

  await git.ensureGitRepo(project.repoPath);
  await git.ensureCleanWorktree(project.repoPath);

  await logger.write("request.txt", userRequirement);
  logger.info("Asking Claude to analyze and plan...");

  const plannerPromptTemplate = await readPrompt("claude-planner.md");
  const plannerPrompt = renderTemplate(plannerPromptTemplate, {
    REPO_PATH: project.repoPath,
    USER_REQUIREMENT: userRequirement,
    CONVERSATION_HISTORY: "(No prior messages — this is the start of the conversation.)"
  });

  const plannerOutput = await runAgent({
    agent: "claude",
    prompt: plannerPrompt,
    cwd: project.repoPath
  });

  await logger.write("claude-plan-output.md", plannerOutput);

  const plan = extractJsonBlock<PlanOutput>(plannerOutput);
  await logger.write("plan.json", JSON.stringify(plan, null, 2));

  if (plan.mode === "answer" || (plan.tasks?.length ?? 0) === 0) {
    const answer = plan.answer?.trim() || plannerOutput.trim();
    await logger.write("answer.md", answer);
    logger.info("Claude responded in answer mode (no code changes needed).");
    console.log("\n=== Claude's answer ===\n");
    console.log(answer);
    console.log("\n=======================\n");
    return;
  }

  const branchName = `ai/${projectName}-${runId}`;
  const worktreePath = await git.createWorktree({
    repoPath: project.repoPath,
    mainBranch: project.mainBranch,
    branchName,
    runId
  });

  await logger.write("worktree.txt", worktreePath);
  await logger.write("branch.txt", branchName);
  logger.info(`Worktree created: ${worktreePath}`);

  await logger.write("tasks.json", JSON.stringify(plan, null, 2));
  logger.info(`Claude created ${plan.tasks.length} task(s).`);

  const state = {
    runId,
    projectName,
    branchName,
    worktreePath,
    tasks: plan.tasks.map((task) => ({
      ...task,
      status: "PENDING"
    }))
  };

  await logger.write("state.json", JSON.stringify(state, null, 2));

  for (const task of plan.tasks) {
    await runTask({
      task,
      userRequirement,
      worktreePath,
      logger,
      git,
      defaultTestCommand: project.testCommand
    });
  }

  logger.info("All tasks processed.");
  logger.info(`Review branch manually: ${branchName}`);
  logger.info(`Worktree: ${worktreePath}`);
}

async function runTask(options: {
  task: PlannedTask;
  userRequirement: string;
  worktreePath: string;
  logger: RunLogger;
  git: GitWorker;
  defaultTestCommand?: string;
}): Promise<void> {
  const { task, userRequirement, worktreePath, logger, git, defaultTestCommand } = options;
  const taskPrefix = task.id.replace(/[^a-zA-Z0-9_-]/g, "_");

  logger.info(`Coding ${task.id}: ${task.title}`);

  let loop = 0;
  let latestReviewInstructions = "";

  while (loop < MAX_REVIEW_LOOPS) {
    loop++;

    const codexPromptTemplate = await readPrompt("codex-coder.md");
    const codexPrompt = renderTemplate(codexPromptTemplate, {
      REPO_PATH: worktreePath,
      USER_REQUIREMENT: userRequirement,
      TASK_JSON: JSON.stringify(
        {
          ...task,
          reviewFeedbackToApply: latestReviewInstructions
        },
        null,
        2
      )
    });

    const codexOutput = await runAgent({
      agent: "codex",
      prompt: codexPrompt,
      cwd: worktreePath
    });

    await logger.write(`${taskPrefix}-codex-loop-${loop}.md`, codexOutput);

    let testOutput = "";
    const testCommand = task.suggestedTestCommand || defaultTestCommand || "";
    if (testCommand.trim()) {
      logger.info(`Running tests for ${task.id}: ${testCommand}`);
      const testResult = await runShell(testCommand, worktreePath);
      testOutput = [
        `exitCode: ${testResult.exitCode}`,
        "",
        "STDOUT:",
        testResult.stdout,
        "",
        "STDERR:",
        testResult.stderr
      ].join("\n");
      await logger.write(`${taskPrefix}-test-loop-${loop}.txt`, testOutput);
    }

    const diff = await git.diff(worktreePath);
    await logger.write(`${taskPrefix}-diff-loop-${loop}.patch`, diff);

    if (!diff.trim()) {
      latestReviewInstructions =
        "No git diff was produced. Implement the task and modify the necessary files.";
      logger.warn(`${task.id}: no diff produced; asking Codex to retry.`);
      continue;
    }

    logger.info(`Reviewing ${task.id} with Claude...`);

    const reviewerPromptTemplate = await readPrompt("claude-reviewer.md");
    const reviewerPrompt = renderTemplate(reviewerPromptTemplate, {
      REPO_PATH: worktreePath,
      USER_REQUIREMENT: userRequirement,
      TASK_JSON: JSON.stringify(task, null, 2),
      GIT_DIFF: diff,
      TEST_OUTPUT: testOutput
    });

    const reviewerOutput = await runAgent({
      agent: "claude",
      prompt: reviewerPrompt,
      cwd: worktreePath
    });

    await logger.write(`${taskPrefix}-claude-review-loop-${loop}.md`, reviewerOutput);

    const review = extractJsonBlock<ReviewOutput>(reviewerOutput);

    if (review.status === "APPROVED") {
      logger.info(`${task.id} approved. Committing.`);
      await git.commit(worktreePath, `${task.id}: ${task.title}`);
      return;
    }

    logger.warn(`${task.id} changes requested.`);
    latestReviewInstructions = JSON.stringify(review, null, 2);
  }

  throw new Error(`${task.id} failed after ${MAX_REVIEW_LOOPS} review loop(s).`);
}
