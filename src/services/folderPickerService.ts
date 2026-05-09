import path from "node:path";
import { execa } from "execa";

export type SelectedFolder = {
  repoPath: string;
  folderName: string;
};

export async function selectProjectFolder(): Promise<SelectedFolder> {
  if (process.platform !== "darwin") {
    throw new Error("Native folder picker is currently supported on macOS only. Paste the repo path manually.");
  }

  const result = await execa("osascript", [
    "-e",
    'POSIX path of (choose folder with prompt "Select a project folder for AI Manager")'
  ], {
    reject: false
  });

  if (result.exitCode !== 0) {
    throw new Error(result.stderr || "Folder selection was cancelled.");
  }

  const repoPath = result.stdout.trim().replace(/\/$/, "");
  return {
    repoPath,
    folderName: path.basename(repoPath)
  };
}
