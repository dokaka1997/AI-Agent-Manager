import fs from "fs-extra";
import { loadProjectsConfig, saveProjectConfig } from "../config.js";
import type { ProjectConfig } from "../types/config.js";
import { commandExists } from "../utils/shell.js";
import { GitWorker } from "../workers/gitWorker.js";

export type ProjectRecord = ProjectConfig & { name: string };

export type ValidationCheck = {
  name: string;
  ok: boolean;
  message: string;
};

export async function listProjects(): Promise<ProjectRecord[]> {
  const config = await loadProjectsConfig();
  return Object.entries(config.projects).map(([name, project]) => ({ name, ...project }));
}

export async function getProject(name: string): Promise<ProjectConfig | undefined> {
  const config = await loadProjectsConfig();
  return config.projects[name];
}

export async function addProject(name: string, project: ProjectConfig): Promise<ProjectRecord> {
  await saveProjectConfig(name, project);
  return { name, ...project };
}

export async function validateProject(project: ProjectConfig): Promise<ValidationCheck[]> {
  const git = new GitWorker();
  const checks: ValidationCheck[] = [];

  checks.push({
    name: "Repo path exists",
    ok: await fs.pathExists(project.repoPath),
    message: project.repoPath
  });

  checks.push(await check("Git repository", () => git.ensureGitRepo(project.repoPath)));
  checks.push(await check("Git status clean", () => git.ensureCleanWorktree(project.repoPath)));

  const claudeFound = await commandExists("claude");
  checks.push({
    name: "claude command",
    ok: claudeFound,
    message: claudeFound ? "Found on PATH" : "Not found on PATH"
  });

  const codexFound = await commandExists("codex");
  checks.push({
    name: "codex command",
    ok: codexFound,
    message: codexFound ? "Found on PATH" : "Not found on PATH"
  });

  return checks;
}

async function check(name: string, action: () => Promise<void>): Promise<ValidationCheck> {
  try {
    await action();
    return { name, ok: true, message: "OK" };
  } catch (error) {
    return {
      name,
      ok: false,
      message: error instanceof Error ? error.message : String(error)
    };
  }
}
