import { execa } from "execa";
import { commandExists } from "../utils/shell.js";

export type AgentStatus = {
  installed: boolean;
  status: "connected" | "not_installed";
};

export type AgentsStatus = {
  claude: AgentStatus;
  codex: AgentStatus;
  git: {
    installed: boolean;
  };
};

export async function getAgentsStatus(): Promise<AgentsStatus> {
  const [claudeInstalled, codexInstalled, gitInstalled] = await Promise.all([
    commandExists("claude"),
    commandExists("codex"),
    commandExists("git")
  ]);

  return {
    claude: {
      installed: claudeInstalled,
      status: claudeInstalled ? "connected" : "not_installed"
    },
    codex: {
      installed: codexInstalled,
      status: codexInstalled ? "connected" : "not_installed"
    },
    git: {
      installed: gitInstalled
    }
  };
}

export function getAgentConnectionInstructions(agent: "claude" | "codex"): {
  title: string;
  commands: string[];
  message: string;
  launched: boolean;
} {
  if (agent === "codex") {
    return {
      title: "Connect Codex",
      commands: ["codex"],
      message: "Run codex in your terminal and login with your ChatGPT subscription, then click Check connection again.",
      launched: false
    };
  }

  return {
    title: "Connect Claude",
    commands: ["claude"],
    message: "Run claude in your terminal and login with your Claude subscription, then click Check connection again.",
    launched: false
  };
}

export async function launchAgentLogin(agent: "claude" | "codex"): Promise<{
  title: string;
  commands: string[];
  message: string;
  launched: boolean;
}> {
  const instructions = getAgentConnectionInstructions(agent);
  const command = instructions.commands[0];

  if (!command || !(await commandExists(command))) {
    return {
      ...instructions,
      message: `${command ?? agent} is not installed or not on PATH. Install it first, then click Check connection again.`
    };
  }

  if (process.platform !== "darwin") {
    return {
      ...instructions,
      message: `${command} is installed. Open a terminal, run ${command}, login, then click Check connection again.`
    };
  }

  const escapedCommand = command.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  const result = await execa("osascript", [
    "-e",
    `tell application "Terminal" to activate`,
    "-e",
    `tell application "Terminal" to do script "${escapedCommand}"`
  ], {
    reject: false
  });

  if (result.exitCode !== 0) {
    return {
      ...instructions,
      message: result.stderr || instructions.message
    };
  }

  return {
    ...instructions,
    launched: true,
    message: `Terminal opened with ${command}. Complete login there, then click Check connection again.`
  };
}
