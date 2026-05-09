#!/usr/bin/env node
import { doctor, run } from "./orchestrator.js";
import { startServer } from "./server/index.js";

async function main(): Promise<void> {
  const [command, projectName, ...rest] = process.argv.slice(2);

  if (!command || command === "help" || command === "--help") {
    printHelp();
    return;
  }

  if (command === "server") {
    await startServer();
    return;
  }

  if (!projectName) {
    throw new Error("Missing project name.");
  }

  if (command === "doctor") {
    await doctor(projectName);
    return;
  }

  if (command === "run") {
    const requirement = rest.join(" ").trim();
    if (!requirement) {
      throw new Error("Missing requirement text.");
    }

    await run(projectName, requirement);
    return;
  }

  throw new Error(`Unknown command: ${command}`);
}

function printHelp(): void {
  console.log(`
AI Manager MVP

Usage:
  ai-manager doctor <projectName>
  ai-manager run <projectName> "<requirement>"
  ai-manager server

Examples:
  npm run dev -- doctor hot-deal
  npm run dev -- run hot-deal "Implement housekeeping data cleanup"
  npm run dev -- server
`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
