import fs from "fs-extra";
import path from "node:path";
import { redactSecrets } from "./safety.js";

export class RunLogger {
  constructor(
    private runDir: string,
    private onLog?: (level: "info" | "warn" | "error", message: string) => void
  ) {}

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
