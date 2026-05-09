import { execa } from "execa";

export type AgentName = "claude" | "codex";

export type AgentOutputEvent = {
  agent: AgentName;
  stream: "stdout" | "stderr";
  chunk: string;
};

function buildClaudeArgs(): string[] {
  const args: string[] = [
    "--print",
    "--permission-mode", "bypassPermissions",
    "--exclude-dynamic-system-prompt-sections"   // share prompt cache across turns
  ];
  // Tunable via env. Defaults pick speed for the chat-style planner.
  // Set to empty string to disable (use Claude CLI's default).
  const model = process.env.AI_MANAGER_PLANNER_MODEL ?? "haiku";
  const effort = process.env.AI_MANAGER_PLANNER_EFFORT ?? "low";
  if (model) args.push("--model", model);
  if (effort) args.push("--effort", effort);
  return args;
}

export async function runAgent(options: {
  agent: AgentName;
  prompt: string;
  cwd: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  onOutput?: (event: AgentOutputEvent) => void;
}): Promise<string> {
  const { agent, prompt, cwd, timeoutMs = 1000 * 60 * 60, signal, onOutput } = options;
  const args = agent === "codex"
    ? ["--ask-for-approval", "never", "exec", "--sandbox", "danger-full-access", "--skip-git-repo-check", "-"]
    : buildClaudeArgs();

  // Use each CLI's non-interactive mode. Calling bare `codex` or `claude`
  // starts a TUI, which fails from the web server because stdin/stderr are not TTYs.
  const child = execa(agent, args, {
    cwd,
    input: prompt,
    timeout: timeoutMs,
    cancelSignal: signal,
    env: {
      TERM: "xterm-256color"
    },
    reject: false
  });

  child.stdout?.on("data", (chunk: Buffer | string) => {
    onOutput?.({ agent, stream: "stdout", chunk: chunk.toString() });
  });

  child.stderr?.on("data", (chunk: Buffer | string) => {
    onOutput?.({ agent, stream: "stderr", chunk: chunk.toString() });
  });

  const result = await child;

  const stdout = result.stdout ?? "";
  const stderr = result.stderr ?? "";

  if ((result.exitCode ?? 0) !== 0) {
    throw new Error(`${agent} failed with exit code ${result.exitCode}\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`);
  }

  return [stdout, stderr ? `\n[stderr]\n${stderr}` : ""].join("");
}
