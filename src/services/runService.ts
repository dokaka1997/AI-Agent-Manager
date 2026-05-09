import EventEmitter from "node:events";
import fs from "fs-extra";
import path from "node:path";
import { execa } from "execa";
import { nanoid } from "nanoid";
import { getProject } from "./projectService.js";
import { RunRepository } from "./runRepository.js";
import { GitWorker } from "../workers/gitWorker.js";
import { runAgent } from "../workers/agentWorker.js";
import { renderTemplate } from "../utils/template.js";
import { extractJsonBlock } from "../utils/json.js";
import { runShell } from "../utils/shell.js";
import { RunLogger } from "../utils/logger.js";
import { sanitizeDiff } from "../utils/safety.js";
import type { ProjectConfig } from "../types/config.js";
import type { PlannedTask, PlanOutput, ReviewOutput, RunMode, RunState, TaskRunState } from "../types/task.js";

const DEFAULT_MAX_REVIEW_LOOPS = 3;

type RunEvent = {
  type: "log" | "state" | "done";
  runId: string;
  data: unknown;
};

export class RunService {
  private events = new EventEmitter();
  private controllers = new Map<string, AbortController>();

  constructor(private repository = new RunRepository()) {
    this.events.setMaxListeners(100);
  }

  onRunEvent(runId: string, listener: (event: RunEvent) => void): () => void {
    const eventName = `run:${runId}`;
    this.events.on(eventName, listener);
    return () => this.events.off(eventName, listener);
  }

  async startRun(
    projectName: string,
    requirement: string,
    maxReviewLoops = DEFAULT_MAX_REVIEW_LOOPS,
    mode: RunMode = "auto",
    conversationHistory?: string
  ): Promise<RunState> {
    const project = await getProject(projectName);
    if (!project) {
      throw new Error(`Unknown project: ${projectName}`);
    }

    const runId = `${new Date().toISOString().replace(/[:.]/g, "-")}-${nanoid(6)}`;
    const now = new Date().toISOString();
    const state: RunState = {
      runId,
      projectName,
      requirement,
      requirementSummary: summarizeRequirement(requirement),
      mode,
      status: "QUEUED",
      createdAt: now,
      updatedAt: now,
      tasks: [],
      reviewResults: []
    };

    await this.repository.saveRun(state);
    const controller = new AbortController();
    this.controllers.set(runId, controller);
    void this.executeRun(state, project, maxReviewLoops, controller, conversationHistory).finally(() => {
      this.controllers.delete(runId);
    });

    return state;
  }

  async startRunWithPlan(
    projectName: string,
    requirement: string,
    plannedTasks: PlannedTask[],
    maxReviewLoops = DEFAULT_MAX_REVIEW_LOOPS,
    mode: RunMode = "auto"
  ): Promise<RunState> {
    const project = await getProject(projectName);
    if (!project) {
      throw new Error(`Unknown project: ${projectName}`);
    }
    if (!plannedTasks.length) {
      throw new Error("No tasks supplied.");
    }

    const runId = `${new Date().toISOString().replace(/[:.]/g, "-")}-${nanoid(6)}`;
    const now = new Date().toISOString();
    const state: RunState = {
      runId,
      projectName,
      requirement,
      requirementSummary: summarizeRequirement(requirement),
      mode,
      status: "QUEUED",
      createdAt: now,
      updatedAt: now,
      tasks: plannedTasks.map((t) => ({ ...t, status: "PENDING" })),
      reviewResults: []
    };

    await this.repository.saveRun(state);
    const controller = new AbortController();
    this.controllers.set(runId, controller);

    void this.executeWithExistingPlan(state, project, maxReviewLoops, controller).finally(() => {
      this.controllers.delete(runId);
    });

    return state;
  }

  private async executeWithExistingPlan(
    state: RunState,
    project: ProjectConfig,
    maxReviewLoops: number,
    controller: AbortController
  ): Promise<void> {
    const logger = this.createLogger(state.runId);
    const git = new GitWorker();
    try {
      state.status = "RUNNING";
      await this.saveAndEmit(state);
      await logger.info(`Starting confirmed run ${state.runId}`);
      await logger.info(`Project: ${state.projectName}`);

      await git.ensureGitRepo(project.repoPath);
      await git.ensureCleanWorktree(project.repoPath);
      this.throwIfStopped(controller);

      await logger.write("request.txt", state.requirement);
      await logger.write("tasks.json", JSON.stringify({ tasks: state.tasks }, null, 2));

      const branchName = `ai/${state.projectName}-${state.runId}`;
      const worktreePath = await git.createWorktree({
        repoPath: project.repoPath,
        mainBranch: project.mainBranch,
        branchName,
        runId: state.runId
      });
      state.branchName = branchName;
      state.worktreePath = worktreePath;
      await logger.write("worktree.txt", worktreePath);
      await logger.write("branch.txt", branchName);
      await logger.info(`Worktree created: ${worktreePath}`);
      await logger.info(`Running ${state.tasks.length} confirmed task(s).`);
      await this.saveAndEmit(state);

      if (state.mode === "manual") {
        state.status = "WAITING_FOR_APPROVAL";
        state.finalInstructions = "Review the planned tasks, then approve them to start Codex.";
        await this.saveAndEmit(state);
        return;
      }

      await this.executePlannedTasks({ state, project, maxReviewLoops, controller, logger });
    } catch (error) {
      if (controller.signal.aborted) {
        state.status = "STOPPED";
        state.finalInstructions = `Run stopped. Review any partial changes manually in ${state.worktreePath ?? "the worktree"}.`;
        await logger.warn("Run stopped by user.");
        await this.saveAndEmit(state);
        return;
      }
      await this.failRun(state, error);
    } finally {
      this.emit(state.runId, { type: "done", runId: state.runId, data: state.status });
    }
  }

  async waitForRun(runId: string, timeoutMs = 1000 * 60 * 60): Promise<RunState> {
    const existing = await this.repository.getRun(runId).catch(() => undefined);
    if (existing && isTerminalStatus(existing.status)) {
      return existing;
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        unsubscribe();
        reject(new Error(`Timed out waiting for run ${runId}`));
      }, timeoutMs);
      const unsubscribe = this.onRunEvent(runId, (event) => {
        if (event.type === "done") {
          clearTimeout(timer);
          unsubscribe();
          this.repository.getRun(runId).then(resolve).catch(reject);
        }
      });
    });
  }

  async approveTasks(runId: string, maxReviewLoops = DEFAULT_MAX_REVIEW_LOOPS): Promise<RunState> {
    const state = await this.repository.getRun(runId);
    const project = await getProject(state.projectName);
    if (!project) {
      throw new Error(`Unknown project: ${state.projectName}`);
    }
    if (!state.worktreePath) {
      throw new Error("Run does not have a worktree yet.");
    }
    if (!state.tasks.length) {
      throw new Error("Run does not have planned tasks yet.");
    }
    if (state.status !== "WAITING_FOR_APPROVAL") {
      throw new Error(`Run is not waiting for task approval. Current status: ${state.status}`);
    }
    if (this.controllers.has(runId)) {
      throw new Error("Run is already active.");
    }

    const controller = new AbortController();
    this.controllers.set(runId, controller);
    const logger = this.createLogger(runId);
    state.status = "RUNNING";
    await logger.info("Tasks approved manually. Starting Codex execution.");
    await this.saveAndEmit(state);

    void this.executePlannedTasks({
      state,
      project,
      maxReviewLoops,
      controller,
      logger
    }).catch(async (error) => {
      if (controller.signal.aborted) {
        state.status = "STOPPED";
        state.finalInstructions = `Run stopped. Review any partial changes manually in ${state.worktreePath ?? "the worktree"}.`;
        await logger.warn("Run stopped by user.");
        await this.saveAndEmit(state);
        return;
      }
      await this.failRun(state, error);
    }).finally(() => {
      this.controllers.delete(runId);
      this.emit(runId, { type: "done", runId, data: state.status });
    });

    return state;
  }

  async rerunFailedTask(runId: string): Promise<RunState> {
    const state = await this.repository.getRun(runId);
    const project = await getProject(state.projectName);
    if (!project) {
      throw new Error(`Unknown project: ${state.projectName}`);
    }
    if (!state.worktreePath) {
      throw new Error("Run does not have a worktree yet.");
    }
    if (this.controllers.has(runId)) {
      throw new Error("Run is already active.");
    }

    const task = state.tasks.find((candidate) => candidate.status === "FAILED");
    if (!task) {
      throw new Error("No failed task found.");
    }

    const controller = new AbortController();
    this.controllers.set(runId, controller);
    state.status = "RUNNING";
    await this.saveAndEmit(state);
    void this.executeTask({
      state,
      project,
      task,
      maxReviewLoops: DEFAULT_MAX_REVIEW_LOOPS,
      controller,
      logger: this.createLogger(runId)
    }).then(async () => {
      state.status = state.tasks.every((candidate) => candidate.status === "APPROVED") ? "COMPLETED" : "RUNNING";
      state.finalInstructions = `Review branch manually: ${state.branchName}\nWorktree: ${state.worktreePath}`;
      await this.saveAndEmit(state);
    }).catch(async (error) => {
      await this.failRun(state, error);
    }).finally(() => {
      this.controllers.delete(runId);
      this.emit(runId, { type: "done", runId, data: state.status });
    });

    return state;
  }

  async stopRun(runId: string): Promise<RunState> {
    const state = await this.repository.getRun(runId);
    const controller = this.controllers.get(runId);
    state.status = controller ? "STOPPING" : state.status;
    await this.saveAndEmit(state);
    controller?.abort();
    return state;
  }

  async getDiff(runId: string): Promise<string> {
    const state = await this.repository.getRun(runId);
    const project = await getProject(state.projectName);
    if (!state.worktreePath || !project) {
      return "";
    }

    const base = `${project.mainBranch}...HEAD`;
    const result = await execa("git", ["diff", base], {
      cwd: state.worktreePath,
      reject: false
    });
    const diff = result.exitCode === 0 ? result.stdout : (await execa("git", ["diff"], {
      cwd: state.worktreePath,
      reject: false
    })).stdout;

    return sanitizeDiff(diff ?? "", project.protectedFiles);
  }

  private async executeRun(
    state: RunState,
    project: ProjectConfig,
    maxReviewLoops: number,
    controller: AbortController,
    conversationHistory?: string
  ): Promise<void> {
    const logger = this.createLogger(state.runId);
    const git = new GitWorker();

    try {
      state.status = "RUNNING";
      await this.saveAndEmit(state);
      await logger.info(`Starting run ${state.runId}`);
      await logger.info(`Project: ${state.projectName}`);

      await git.ensureGitRepo(project.repoPath);
      await git.ensureCleanWorktree(project.repoPath);
      this.throwIfStopped(controller);

      await logger.write("request.txt", state.requirement);
      await logger.info("Asking Claude to analyze and plan...");

      const historyBlock = conversationHistory && conversationHistory.trim().length
        ? conversationHistory.trim()
        : "(No prior messages — this is the start of the conversation.)";
      const plannerPrompt = renderTemplate(await readPrompt("claude-planner.md"), {
        REPO_PATH: project.repoPath,
        USER_REQUIREMENT: state.requirement,
        CONVERSATION_HISTORY: historyBlock
      });
      const plannerOutput = await runAgent({ agent: "claude", prompt: plannerPrompt, cwd: project.repoPath, signal: controller.signal });
      await logger.write("claude-plan-output.md", plannerOutput);

      const plan = extractJsonBlock<PlanOutput>(plannerOutput);
      await logger.write("plan.json", JSON.stringify(plan, null, 2));

      if (plan.mode === "answer" || (plan.tasks?.length ?? 0) === 0) {
        const answer = plan.answer?.trim() || plannerOutput.trim();
        state.answer = answer;
        state.tasks = [];
        state.proposedTasks = plan.proposedTasks && plan.proposedTasks.length ? plan.proposedTasks : undefined;
        state.status = "ANSWERED";
        state.finalInstructions = state.proposedTasks
          ? "Claude proposed tasks. Awaiting user confirmation before running Codex."
          : "Claude answered without code changes. No worktree was created.";
        await logger.info(state.proposedTasks
          ? `Claude proposed ${state.proposedTasks.length} task(s) — awaiting confirmation.`
          : "Claude responded in answer mode (no code changes needed).");
        await this.saveAndEmit(state);
        return;
      }

      this.throwIfStopped(controller);
      const branchName = `ai/${state.projectName}-${state.runId}`;
      const worktreePath = await git.createWorktree({
        repoPath: project.repoPath,
        mainBranch: project.mainBranch,
        branchName,
        runId: state.runId
      });
      state.branchName = branchName;
      state.worktreePath = worktreePath;
      await logger.write("worktree.txt", worktreePath);
      await logger.write("branch.txt", branchName);
      await logger.info(`Worktree created: ${worktreePath}`);

      state.tasks = plan.tasks.map((task) => ({ ...task, status: "PENDING" }));
      await logger.write("tasks.json", JSON.stringify(plan, null, 2));
      await logger.info(`Claude created ${plan.tasks.length} task(s).`);
      await this.saveAndEmit(state);

      if (state.mode === "manual") {
        state.status = "WAITING_FOR_APPROVAL";
        state.finalInstructions = "Review the planned tasks, then approve them to start Codex.";
        await logger.info("Manual mode: waiting for task approval before starting Codex.");
        await this.saveAndEmit(state);
        return;
      }

      await this.executePlannedTasks({ state, project, maxReviewLoops, controller, logger });
    } catch (error) {
      if (controller.signal.aborted) {
        state.status = "STOPPED";
        state.finalInstructions = `Run stopped. Review any partial changes manually in ${state.worktreePath ?? "the worktree"}.`;
        await logger.warn("Run stopped by user.");
        await this.saveAndEmit(state);
        return;
      }
      await this.failRun(state, error);
    } finally {
      this.emit(state.runId, { type: "done", runId: state.runId, data: state.status });
    }
  }

  private async executePlannedTasks(options: {
    state: RunState;
    project: ProjectConfig;
    maxReviewLoops: number;
    controller: AbortController;
    logger: RunLogger;
  }): Promise<void> {
    const { state, project, maxReviewLoops, controller, logger } = options;
    state.status = "RUNNING";
    await this.saveAndEmit(state);

    for (const task of state.tasks) {
      if (task.status === "APPROVED") {
        continue;
      }
      this.throwIfStopped(controller);
      await this.executeTask({ state, project, task, maxReviewLoops, controller, logger });
    }

    state.status = "COMPLETED";
    state.finalInstructions = `Review branch manually: ${state.branchName}\nWorktree: ${state.worktreePath}`;
    await logger.info("All tasks processed.");
    await logger.info(`Review branch manually: ${state.branchName}`);
    await logger.info(`Worktree: ${state.worktreePath}`);
    await this.saveAndEmit(state);
  }

  private async executeTask(options: {
    state: RunState;
    project: ProjectConfig;
    task: TaskRunState;
    maxReviewLoops: number;
    controller: AbortController;
    logger: RunLogger;
  }): Promise<void> {
    const { state, project, task, maxReviewLoops, controller, logger } = options;
    if (!state.worktreePath) {
      throw new Error("Missing worktree path.");
    }

    const git = new GitWorker();
    const taskPrefix = task.id.replace(/[^a-zA-Z0-9_-]/g, "_");
    let latestReviewInstructions = task.latestReview ? JSON.stringify(task.latestReview, null, 2) : "";

    await logger.info(`Coding ${task.id}: ${task.title}`);
    task.status = "CODING";
    task.error = undefined;
    await this.saveAndEmit(state);

    for (let loop = 1; loop <= maxReviewLoops; loop++) {
      task.loopCount = loop;
      task.status = "CODING";
      await this.saveAndEmit(state);
      this.throwIfStopped(controller);

      const codexPrompt = renderTemplate(await readPrompt("codex-coder.md"), {
        REPO_PATH: state.worktreePath,
        USER_REQUIREMENT: state.requirement,
        TASK_JSON: JSON.stringify({ ...task, reviewFeedbackToApply: latestReviewInstructions }, null, 2)
      });
      const codexOutput = await runAgent({ agent: "codex", prompt: codexPrompt, cwd: state.worktreePath, signal: controller.signal });
      await logger.write(`${taskPrefix}-codex-loop-${loop}.md`, codexOutput);

      let testOutput = "";
      const testCommand = task.suggestedTestCommand || project.testCommand || "";
      if (testCommand.trim()) {
        await logger.info(`Running tests for ${task.id}: ${testCommand}`);
        const testResult = await runShell(testCommand, state.worktreePath);
        testOutput = [`exitCode: ${testResult.exitCode}`, "", "STDOUT:", testResult.stdout, "", "STDERR:", testResult.stderr].join("\n");
        await logger.write(`${taskPrefix}-test-loop-${loop}.txt`, testOutput);
      }

      const diff = await git.diff(state.worktreePath);
      await logger.write(`${taskPrefix}-diff-loop-${loop}.patch`, sanitizeDiff(diff, project.protectedFiles));
      if (!diff.trim()) {
        latestReviewInstructions = "No git diff was produced. Implement the task and modify the necessary files.";
        task.status = "CHANGES_REQUESTED";
        task.latestReviewSummary = latestReviewInstructions;
        await logger.warn(`${task.id}: no diff produced; asking Codex to retry.`);
        await this.saveAndEmit(state);
        continue;
      }

      task.status = "REVIEWING";
      await this.saveAndEmit(state);
      await logger.info(`Reviewing ${task.id} with Claude...`);

      const reviewerPrompt = renderTemplate(await readPrompt("claude-reviewer.md"), {
        REPO_PATH: state.worktreePath,
        USER_REQUIREMENT: state.requirement,
        TASK_JSON: JSON.stringify(task, null, 2),
        GIT_DIFF: diff,
        TEST_OUTPUT: testOutput
      });
      const reviewerOutput = await runAgent({ agent: "claude", prompt: reviewerPrompt, cwd: state.worktreePath, signal: controller.signal });
      await logger.write(`${taskPrefix}-claude-review-loop-${loop}.md`, reviewerOutput);

      const review = extractJsonBlock<ReviewOutput>(reviewerOutput);
      task.latestReview = review;
      task.latestReviewSummary = review.summary;
      state.reviewResults.push(review);

      if (review.status === "APPROVED") {
        await logger.info(`${task.id} approved. Committing.`);
        await git.commit(state.worktreePath, `${task.id}: ${task.title}`);
        task.status = "APPROVED";
        await this.saveAndEmit(state);
        return;
      }

      task.status = "CHANGES_REQUESTED";
      latestReviewInstructions = JSON.stringify(review, null, 2);
      await logger.warn(`${task.id} changes requested.`);
      await this.saveAndEmit(state);
    }

    task.status = "FAILED";
    task.error = `${task.id} failed after ${maxReviewLoops} review loop(s).`;
    await this.saveAndEmit(state);
    throw new Error(task.error);
  }

  private createLogger(runId: string): RunLogger {
    return new RunLogger(this.repository.runDir(runId), (level, message) => {
      this.emit(runId, {
        type: "log",
        runId,
        data: { level, message, at: new Date().toISOString() }
      });
    });
  }

  private async failRun(state: RunState, error: unknown): Promise<void> {
    const logger = this.createLogger(state.runId);
    state.status = "FAILED";
    state.error = error instanceof Error ? error.message : String(error);
    await logger.error(state.error);
    await this.saveAndEmit(state);
  }

  private async saveAndEmit(state: RunState): Promise<void> {
    state.updatedAt = new Date().toISOString();
    await this.repository.saveRun(state);
    this.emit(state.runId, { type: "state", runId: state.runId, data: state });
  }

  private emit(runId: string, event: RunEvent): void {
    this.events.emit(`run:${runId}`, event);
  }

  private throwIfStopped(controller: AbortController): void {
    if (controller.signal.aborted) {
      throw new Error("Run stopped by user.");
    }
  }
}

async function readPrompt(name: string): Promise<string> {
  return fs.readFile(path.join("prompts", name), "utf8");
}

function summarizeRequirement(requirement: string): string {
  const compact = requirement.replace(/\s+/g, " ").trim();
  return compact.length > 120 ? `${compact.slice(0, 117)}...` : compact;
}

function isTerminalStatus(status: RunState["status"]): boolean {
  return status === "COMPLETED" || status === "FAILED" || status === "STOPPED" || status === "ANSWERED" || status === "WAITING_FOR_APPROVAL";
}
