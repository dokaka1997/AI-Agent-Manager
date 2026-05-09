# AI Manager MVP

Local orchestrator for a two-agent coding workflow:

- **Claude Code CLI**: architect, planner, reviewer
- **Codex CLI**: implementation/coding
- **Git worktree**: isolate AI changes from your main branch
- **No API key required** if your `claude` and `codex` CLIs are already logged in via subscription

## What this MVP does

Given a project and a requirement, it will:

1. Ask Claude to analyze the repo and create a task plan.
2. Parse the task list from Claude output.
3. Create a dedicated Git worktree and branch.
4. Send each task to Codex.
5. Collect `git diff`.
6. Ask Claude to review the diff.
7. If approved, commit the task.
8. If changes are requested, send feedback back to Codex and retry.
9. Save all logs and state under `runs/<runId>`.

## Install

```bash
cd ai-manager-mvp
npm install
npm run build
```

## Prerequisites

Make sure these commands work in your terminal:

```bash
claude --version
codex --version
```

And make sure both are already logged in.

## Configure projects

Edit:

```bash
config/projects.yaml
```

Example:

```yaml
projects:
  hot-deal:
    repoPath: /Users/do/projects/hot_deal
    mainBranch: main
    testCommand: ./gradlew test
    buildCommand: ./gradlew build
    protectedFiles:
      - .env
      - .env.*
      - "**/application-prod.yml"
      - "**/secrets/**"
```

## Run

```bash
npm run dev -- run hot-deal "Implement housekeeping data cleanup for MySQL and MongoDB"
```

Or after build:

```bash
npm run build
node dist/index.js run hot-deal "Implement housekeeping data cleanup for MySQL and MongoDB"
```

## Dry run

This validates config and repo state without invoking agents:

```bash
npm run dev -- doctor hot-deal
```

## Web UI

Start the local UI server:

```bash
npm run dev -- server
```

Then open:

```text
http://localhost:3000
```

You can also use the convenience script:

```bash
npm run server
```

The UI lets you:

- Add and validate projects from `config/projects.yaml`.
- Start a run without blocking the HTTP request.
- Watch run status, task states, logs, review results, and diff output.
- Stop a run or re-run the first failed task.
- Copy the generated branch name and worktree path for manual review.

Runtime state and sanitized logs are saved under `runs/<runId>`. The UI uses local CLI commands (`claude`, `codex`, and configured project test commands); it does not use OpenAI or Anthropic API keys.

### Dashboard UI

The UI is a dark local dashboard with:

- Left navigation for Dashboard, Projects, Runs, Tasks, Logs, Diffs, and Settings.
- Agent status checks for `claude`, `codex`, and `git`.
- Account connection buttons that show terminal login instructions instead of automating login.
- A browser folder picker for project discovery, plus an Advanced manual `repoPath` field for full local orchestration.
- Recent runs table, task board, live SSE logs, diff viewer, branch copy, worktree copy, stop, and failed-task retry controls.

Screenshot placeholder:

```text
docs/screenshots/dashboard.png
```

Native absolute folder browsing depends on browser support for the File System Access API, or a future Electron/Tauri desktop shell. In a normal browser, use the Advanced repo path field when the selected folder does not expose an absolute local path.

## Important safety notes

This MVP intentionally does **not** auto-push, auto-merge, or deploy.

Review the generated branch manually before merging.

The UI hides protected file diffs for `.env`, `.env.*`, `secrets/**`, and `application-prod.yml` by default, and redacts common secret-looking log values. Treat generated branches as untrusted until you inspect and test them yourself.

## Recommended workflow

```bash
npm run dev -- run hot-deal "Analyze repo and implement small feature X"
cd ../hot_deal-ai/<runId>
git status
git log --oneline
git diff main...HEAD
```

Then manually test and merge.
