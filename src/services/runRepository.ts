import fs from "fs-extra";
import path from "node:path";
import type { RunState } from "../types/task.js";

export class RunRepository {
  constructor(private runsDir = "runs") {}

  async listRuns(): Promise<RunState[]> {
    await fs.ensureDir(this.runsDir);
    const entries = await fs.readdir(this.runsDir);
    const runs = await Promise.all(
      entries.map(async (entry) => {
        try {
          return await this.getRun(entry);
        } catch {
          return undefined;
        }
      })
    );

    return runs
      .filter((run): run is RunState => Boolean(run))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async getRun(runId: string): Promise<RunState> {
    const raw = await fs.readFile(this.statePath(runId), "utf8");
    return normalizeRunState(runId, JSON.parse(raw) as Partial<RunState>);
  }

  async saveRun(state: RunState): Promise<void> {
    await fs.ensureDir(this.runDir(state.runId));
    await fs.writeFile(this.statePath(state.runId), JSON.stringify(state, null, 2), "utf8");
  }

  async getLogs(runId: string): Promise<string> {
    const logPath = path.join(this.runDir(runId), "run.log");
    if (!(await fs.pathExists(logPath))) {
      return "";
    }
    return fs.readFile(logPath, "utf8");
  }

  runDir(runId: string): string {
    return path.join(this.runsDir, runId);
  }

  private statePath(runId: string): string {
    return path.join(this.runDir(runId), "state.json");
  }
}

function normalizeRunState(runId: string, state: Partial<RunState>): RunState {
  const createdAt = state.createdAt ?? runId.slice(0, 24);
  const requirement = state.requirement ?? "";
  return {
    runId: state.runId ?? runId,
    projectName: state.projectName ?? "unknown",
    requirement,
    requirementSummary: state.requirementSummary ?? (requirement || "(legacy CLI run)"),
    mode: state.mode ?? "auto",
    status: state.status ?? "COMPLETED",
    createdAt,
    updatedAt: state.updatedAt ?? createdAt,
    branchName: state.branchName,
    worktreePath: state.worktreePath,
    tasks: state.tasks ?? [],
    reviewResults: state.reviewResults ?? [],
    finalInstructions: state.finalInstructions,
    answer: state.answer,
    proposedTasks: state.proposedTasks,
    error: state.error
  };
}
