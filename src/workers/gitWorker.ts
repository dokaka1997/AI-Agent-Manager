import fs from "fs-extra";
import path from "node:path";
import { runShell } from "../utils/shell.js";

export class GitWorker {
  async ensureGitRepo(repoPath: string): Promise<void> {
    const result = await runShell("git rev-parse --is-inside-work-tree", repoPath);
    if (result.exitCode !== 0 || result.stdout.trim() !== "true") {
      throw new Error(`Not a git repository: ${repoPath}`);
    }
  }

  async ensureCleanWorktree(repoPath: string): Promise<void> {
    const result = await runShell("git status --porcelain", repoPath);
    if (result.exitCode !== 0) {
      throw new Error(`Could not check git status: ${result.stderr}`);
    }
    if (result.stdout.trim().length > 0) {
      throw new Error(
        `Repository has uncommitted changes. Commit/stash first:\n${result.stdout}`
      );
    }
  }

  async createWorktree(options: {
    repoPath: string;
    mainBranch: string;
    branchName: string;
    runId: string;
  }): Promise<string> {
    const parent = path.join(path.dirname(options.repoPath), `${path.basename(options.repoPath)}-ai`);
    await fs.ensureDir(parent);

    const worktreePath = path.join(parent, options.runId);
    await fs.remove(worktreePath);

    const cmd = `git fetch --all --prune && git worktree add "${worktreePath}" -b "${options.branchName}" "${options.mainBranch}"`;
    const result = await runShell(cmd, options.repoPath);

    if (result.exitCode !== 0) {
      throw new Error(`Failed to create worktree:\n${result.stderr || result.stdout}`);
    }

    return worktreePath;
  }

  async diff(repoPath: string): Promise<string> {
    const result = await runShell("git diff -- .", repoPath);
    return result.stdout;
  }

  async status(repoPath: string): Promise<string> {
    const result = await runShell("git status --short", repoPath);
    return result.stdout;
  }

  async commit(repoPath: string, message: string): Promise<void> {
    const add = await runShell("git add .", repoPath);
    if (add.exitCode !== 0) {
      throw new Error(`git add failed:\n${add.stderr || add.stdout}`);
    }

    const commit = await runShell(`git commit -m "${message.replace(/"/g, '\\"')}"`, repoPath);
    if (commit.exitCode !== 0) {
      const status = await this.status(repoPath);
      if (!status.trim()) {
        return;
      }
      throw new Error(`git commit failed:\n${commit.stderr || commit.stdout}`);
    }
  }
}
