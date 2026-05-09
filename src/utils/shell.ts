import { execa } from "execa";

export type CommandResult = {
  exitCode: number;
  stdout: string;
  stderr: string;
};

export async function runShell(command: string, cwd: string): Promise<CommandResult> {
  const result = await execa(command, {
    cwd,
    shell: true,
    reject: false,
    all: false
  });

  return {
    exitCode: result.exitCode ?? 0,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? ""
  };
}

export async function commandExists(command: string): Promise<boolean> {
  const result = await execa("sh", ["-lc", `command -v ${command}`], {
    reject: false
  });

  return result.exitCode === 0;
}
