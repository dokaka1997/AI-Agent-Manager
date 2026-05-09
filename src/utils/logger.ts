import fs from "fs-extra";
import path from "node:path";
import { redactSecrets } from "./safety.js";

type AgentOutputHookEvent = {
  agent: "claude" | "codex";
  stream: "stdout" | "stderr";
  chunk: string;
};

declare global {
  var __AI_MANAGER_AGENT_OUTPUT_HOOK__: ((event: AgentOutputHookEvent) => void) | undefined;
}

export class RunLogger {
  constructor(
    private runDir: string,
    private onLog?: (level: "info" | "warn" | "error", message: string) => void
  ) {
    globalThis.__AI_MANAGER_AGENT_OUTPUT_HOOK__ = (event) => {
      const chunk = event.chunk.replace(/\r/g, "").trimEnd();
      if (!chunk.trim()) {
        return;
      }
      void this.info(`[${event.agent} ${event.stream}] ${chunk}`);
    };
  }

  async write(name: string, content: string): Promise<void> {
    await fs.ensureDir(this.runDir);
    await fs.writeFile(path.join(this.runDir, name), redactSecrets(content), "utf8");
  }

  async append(name: string, content: string): Promise<void> {
    await fs.ensureDir(this.runDir);
    await fs.appendFile(path.join(this.runDir, name), redactSecrets(content), "utf8");
  }

  info(message: string): Promise<void> {
    return this.log("info", message);
  }

  warn(message: string): Promise<void> {
    return this.log("warn", message);
  }

  error(message: string): Promise<void> {
    return this.log("error", message);
  }

  private async log(level: "info" | "warn" | "error", message: string): Promise<void> {
    const safeMessage = redactSecrets(message);
    const line = `[${new Date().toISOString()}] [${level}] ${safeMessage}`;
    if (level === "error") {
      console.error(`[ai-manager][error] ${safeMessage}`);
    } else if (level === "warn") {
      console.warn(`[ai-manager][warn] ${safeMessage}`);
    } else {
      console.log(`[ai-manager] ${safeMessage}`);
    }
    this.onLog?.(level, safeMessage);
    await this.append("run.log", `${line}\n`);
  }
}
