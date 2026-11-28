# Fledge server API

The server listens on `http://127.0.0.1:4317` (`FLEDGE_PORT`), loopback only. Types for every
request and response live in [`packages/core/src/api.ts`](../packages/core/src/api.ts) and are
exported from `@fledge/core`; this page describes the same contract in prose. Event, session,
task and report types are in `events.ts`, `session.ts`, `task.ts` and `report.ts` next to it.

All bodies are JSON (`content-type: application/json`). Timestamps are ISO 8601 UTC strings.
Paths inside a workspace are relative with forward slashes (`src/cart.js`).

## Auth

| Surface | Credential |
| --- | --- |
| `/api/*` (except `/api/health`) | `Authorization: Bearer <UI token>` |
| `/ws/*` | the UI token, as a bearer header or as a WebSocket subprotocol (below) |
| `/mcp` | `Authorization: Bearer <MCP token>` (a different token) |
| `/hooks/claude/<hookToken>` | the per-session hook token in the path; posts hook events only |

**UI token flow.** The server generates a random UI token at every start and prints one line:

```
Fledge is running. Open http://localhost:5173/#token=<UI token>
```

The token is in the URL fragment, so it never reaches a server log. The UI should read
`location.hash`, keep the token (sessionStorage), remove it from the address bar with
`history.replaceState`, and send it on every request. A 401 means the server restarted and issued
a new token: ask the user to open the freshly printed link. Under `pnpm dev:server` the link
points at the Vite dev server (`--ui-origin http://localhost:5173`); without that flag it points at
the server itself, which serves `apps/web/dist` when built.

**WebSocket auth.** Browsers cannot set headers on a WebSocket, so pass the token as a second
subprotocol: `new WebSocket(url, wsProtocols(token))`, which offers `["fledge.v1",
"fledge.token.<token>"]`. The server selects `fledge.v1` and never echoes the token back. A bad
or missing token fails the handshake with HTTP 401.

**MCP token.** Random per start unless `FLEDGE_MCP_TOKEN` is set. The UI can show it from
`GET /api/mcp` so the user can configure an outside MCP client.

**Host and Origin.** Every request must carry `Host: 127.0.0.1:<port>` or `localhost:<port>`. A
request with an `Origin` header must come from the server's own origin or an allowed UI origin
(`http://localhost:5173`, `http://127.0.0.1:5173`, `--ui-origin`, and `FLEDGE_ALLOWED_ORIGINS`,
comma separated). Otherwise: 403. The Vite dev proxy sets `changeOrigin` so Host passes.

**Isolation from the assessed agent.** Terminals, test runs and every other child process get the
server's environment minus every `FLEDGE_*` variable; the UI and MCP tokens are never in a
child's environment or on disk. A Claude terminal only gets the hook URL (inside a settings file
under `FLEDGE_HOME/sessions/<id>/`), which can post hook events and nothing else.

## Errors

Every non-2xx response has this body:

```json
{ "error": { "code": "session_not_found", "message": "No session 3f2c….", "details": [] } }
```

`details` appears only for `bad_request` validation failures (zod issues) and `invalid_task`.

| Status | Codes |
| --- | --- |
| 400 | `bad_request`, `workspace_not_found`, `not_a_git_repo`, `invalid_task`, `no_task`, `no_test_command`, `path_outside_workspace`, `tool_not_installed` |
| 401 | `unauthorized` |
| 403 | `forbidden` (Host or Origin) |
| 404 | `not_found`, `session_not_found`, `file_not_found`, `terminal_not_found` |
| 405 | `method_not_allowed` |
| 409 | `session_ended` (writes, tests and terminals on an ended session) |
| 413 | `payload_too_large` (8 MB API bodies), `file_too_large` (files over 1 MB) |
| 500 | `internal` |

## Routes

### Health, tools, MCP info

- `GET /api/health` (no token) → `HealthResponse` `{ ok: true, name: "fledge", version, apiVersion: 1 }`
- `GET /api/tools` → `{ tools: ToolInfo[] }`, one per terminal kind in the order `claude`,
  `codex`, `gemini`, `shell`: `{ kind, label, installed, version, recorded }`. `version` is the
  first line of `<tool> --version` or null; `recorded` says whether Fledge records the tool's
  actions (only Claude Code today). Cached for one minute.
- `GET /api/mcp` → `{ url, token, tools }` for configuring an outside MCP client.

### Sessions

- `POST /api/sessions` `{ workspaceRoot, title?, provider?, model? }` → 201 `SessionDetail`.
  `workspaceRoot` is an absolute folder inside a git work tree. Fledge reads
  `fledge.task.json` there and snapshots it into the session (later edits to the file change
  nothing), records the starting HEAD, and snapshots the workspace files for later diffs.
  Errors: `workspace_not_found`, `not_a_git_repo` (with a message telling the user to run
  `git init`), `invalid_task`.
- `GET /api/sessions?limit=50` → `{ sessions: SessionSummary[] }`, newest first, limit 1 to 500.
- `GET /api/sessions/:id` → `SessionDetail` (a `SessionSummary` plus `task`).
- `POST /api/sessions/:id/end` → `SessionDetail`. Runs a final ground-truth pass, kills the
  session's terminals and appends `session.end`. Ending twice returns the ended session.
- `GET /api/sessions/:id/task` → `{ task: Task | null }`.
- `GET /api/sessions/:id/events?afterSeq=-1&limit=500` → `{ events, nextAfterSeq }`. Pages in
  seq order; pass `nextAfterSeq` as `afterSeq` for the next page; null means the end. Limit 1 to 2000.
- `GET /api/sessions/:id/verify` → `{ sessionId, checked, firstBrokenSeq, ok }`, re-hashing the log.
- `GET /api/sessions/:id/report` → `Report`, computed on request (see below).

`SessionSummary` fields: `id`, `title`, `workspaceRoot`, `provider`, `model`, `createdAt`,
`firstActivityAt` (first event after `session.start`; null before), `endedAt`, `status`
(`recording` | `ended`), `eventCount`, `lastSeq`, `hasGap`, `startHeadSha`, `taskId`, `taskTitle`.
A time-limit countdown can use `task.timeLimitMinutes` from `createdAt` or `firstActivityAt`.

`Task`: `{ id, title, instructions, checklist: string[], testCommand: string | null, timeLimitMinutes: number | null }`.

### Files (built-in editor)

All paths are relative to the workspace. Absolute paths, `..` escapes, anything under `.git` and
symlinks that leave the workspace are rejected with `path_outside_workspace`.

- `GET /api/sessions/:id/files/tree` → `{ root: FileTreeNode }`. Files git would track
  (committed or untracked, minus `.gitignore`d), skipping `.git` and `node_modules`. Nodes are
  `{ name, path, type: "file" | "dir", children? }`, directories first, then by name.
- `GET /api/sessions/:id/files/content?path=src/cart.js` → `{ path, content, size, binary }`.
  `content` is null for binary files. 404 `file_not_found`, 413 `file_too_large` over 1 MB.
- `PUT /api/sessions/:id/files/content` `{ path, content }` → `{ path, created, additions, deletions, seq }`.
  Writes UTF-8 text (creating folders) and records a `file.edit` with `actor: "human"`. `seq` is
  null when the content did not change. 409 once the session ended.
- `GET /api/sessions/:id/changes` → `{ files: FileChange[] }`: the workspace now versus the
  session start, per changed file: `{ path, status: "added" | "modified" | "deleted", additions,
  deletions, diff, binary, changedBy, lastChangedBy, lastChangedAt }`. `diff` is a unified diff
  (null for binary or files over 1 MB). `changedBy` lists who the log says edited the file
  (`agent`, `human`, or empty when no edit is on record yet).

### Tests

- `POST /api/sessions/:id/tests` → `TestRunResponse` `{ ok, command, exitCode, timedOut,
  durationMs, passed, failed, runner, output, outputTruncated, seq }`. Runs the snapshotted
  task's `testCommand` through the platform shell in the workspace (5 minute limit; `CI=true`),
  returns the last 16 KB of interleaved output and records a `test.run` with `origin: "app"`.
  `ok` means exit code 0. `passed`/`failed` are parsed from the output when the runner is known
  (node, vitest, jest, pytest, go, cargo, dotnet, bun). Errors: `no_task`, `no_test_command`,
  `session_ended`. The request stays open until the run finishes.

### Terminals

Terminals are pseudo-terminals (node-pty) running in the workspace. They live in server memory:
a server restart ends them.

- `POST /api/sessions/:id/terminals` `{ kind: "claude" | "codex" | "gemini" | "shell", cols?, rows? }`
  → 201 `TerminalInfo` `{ id, sessionId, kind, title, pid, cols, rows, status, exitCode, createdAt }`.
  Defaults 120 x 32. `claude` runs `claude --settings <file>` with Fledge's recording hooks (no user
  or project Claude config is touched); `shell` runs PowerShell on Windows (pwsh if installed) or
  `$SHELL` elsewhere. Records a `tool.call` with `tool: "launch:<kind>"`, source `user`.
  Errors: `tool_not_installed`, `session_ended`.
- `GET /api/sessions/:id/terminals` → `{ terminals: TerminalInfo[] }`.
- `DELETE /api/sessions/:id/terminals/:terminalId` → `TerminalInfo`; kills the process.
  Exited terminals stay listed with `status: "exited"`.

## WebSockets

Messages are JSON text frames.

### `/ws/sessions/:id/events?afterSeq=-1`

Server to client only (`EventStreamMessage`):

- `{ "type": "event", "event": FledgeEvent }`: every event after `afterSeq`, in seq order, first
  the backlog, then live as events are appended.
- `{ "type": "ready", "lastSeq": number | null }`: sent once, after the backlog.

To resume after a disconnect, reconnect with `afterSeq` set to the last seq you received.
Ending the session arrives as a `session.end` event; the socket stays open.

### `/ws/terminals/:terminalId`

Client to server (`TerminalClientMessage`):

- `{ "type": "input", "data": "ls\r" }`: keystrokes, as xterm.js `onData` gives them.
- `{ "type": "resize", "cols": 120, "rows": 40 }`.

Server to client (`TerminalServerMessage`):

- `{ "type": "snapshot", "data": string, "terminal": TerminalInfo }`: sent first, with up to
  256 KB of recent output to repaint the screen. Several sockets may attach to one terminal.
- `{ "type": "output", "data": string }`.
- `{ "type": "exit", "exitCode": number, "signal": number | null }`.

Close codes: 4400 for an invalid message, 4404 when the terminal is gone. A handshake for an
unknown session or terminal fails with HTTP 404.

## Events

Every event: `{ v: 1, session, seq, ts, source: "agent" | "user" | "system" | "recorder", type,
provider: string | null, data, prev, hash }`. `seq` starts at 0 for `session.start`; `prev` is the
previous event's hash (null for the first); `hash` is sha256 of the canonical JSON (keys sorted,
no whitespace) of the event without `hash`. Secrets are redacted and every string in `data` is
cut at 16 KB before hashing. The events table rejects UPDATE and DELETE.

| type | data |
| --- | --- |
| `session.start` | `{ title, workspaceRoot, provider, model, task, headSha }` |
| `session.end` | `{ reason }` |
| `prompt.submitted` | `{ itemId, text, chars, intent: "prompt" \| "command" }` |
| `agent.response` | `{ itemId, text, chars, phase }` |
| `tool.call` | `{ itemId, tool, kind: "search" \| "web" \| "approval" \| "subagent" \| "plan" \| "other", input }` |
| `tool.result` | `{ itemId, tool, status, durationMs, output, approval? }` |
| `file.edit` | `{ itemId, path, additions, deletions, diff, actor: "agent" \| "human" }` |
| `command.run` | `{ itemId, command, exitCode, failed, durationMs, output }` |
| `test.run` | `{ itemId, command, passed, failed, ok, runner, origin: "agent" \| "app" \| "mcp" }` |
| `git.commit` | `{ sha, message, filesChanged, origin: "agent" \| "detected" }` |

For a timeline: `tool.call` with `kind: "approval"` is a permission prompt; `tool.call` with a
`tool` starting `launch:` is the user opening a terminal; `tool.result.approval.latencyMs` is how
long the user took to approve. Events with the same `itemId` belong to one tool use.

## Report

`GET /api/sessions/:id/report` returns `Report`: `session`, `scoringVersion`, `overallScore`
(0 to 100 or null), `band` (`strong` | `good` | `borderline` | `weak` | null), `skills` (six, in
display order, each `{ key, label, score | null, weight, evidence[] }`), `metrics` (`{ key, label,
value, unit: "count" | "percent" | "seconds" | "boolean", detail }`), `keyMoments` (`{ seq, ts,
kind: "strength" | "concern" | "neutral", title, detail }`, link them to events by `seq`),
`toolUse` (`{ label, share }`), `chain` (`{ checked, firstBrokenSeq }`), `selfRecorded: true`
and `generatedAt`. A null score means the session gave nothing to measure it by; the overall
score needs at least two measured skills. `code_quality` is always null for now.

## Claude Code hooks

`POST /hooks/claude/:hookToken` takes Claude Code's HTTP hook input (UserPromptSubmit,
PreToolUse, PermissionRequest, PostToolUse, PostToolUseFailure, Stop) and answers 204 with no
body, which Claude Code treats as "no decision". Unknown hook tokens get 404. The UI never calls
this; it is listed so the proxy configuration makes sense.

## MCP

Streamable HTTP at `/mcp` (MCP TypeScript SDK v2, protocol 2026-07-28 with stateless fallback for
2025 clients), bearer MCP token. Tools: `fledge_list_sessions`, `fledge_get_session_events`,
`fledge_get_report`, `fledge_get_task`, `fledge_run_tests`. Results come as JSON text plus
`structuredContent`; errors as `isError` results with `<code>: <message>`.
