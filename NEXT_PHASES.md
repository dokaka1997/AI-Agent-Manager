# Next phases

## Phase 2: Better CLI compatibility

Different versions of Claude/Codex CLI may expose different non-interactive flags.
If stdin mode does not work, update:

```text
src/workers/agentWorker.ts
```

Possible alternatives:
- `claude -p "<prompt>"`
- `codex exec "<prompt>"`
- `codex --ask-for-approval never "<prompt>"`

Keep the rest of the orchestrator unchanged.

## Phase 3: SQLite state

Replace JSON state with SQLite:

- runs
- tasks
- agent_logs
- reviews
- commits

## Phase 4: UI

Add:

- Next.js frontend
- SSE/WebSocket live logs
- task board
- diff viewer
- approve/reject controls

## Phase 5: Security guardrails

Add:

- protected file scanner
- command allowlist
- max diff size
- max file count changed
- manual approval before destructive commands
- manual approval before push
