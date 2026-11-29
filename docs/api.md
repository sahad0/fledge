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

The `fledge` command (`pnpm start` from the repo, which builds `apps/web` first when needed)
listens on 4317 or the next free port (`--port <n>` sets the first port tried), serves the built
UI and opens it in an Edge or Chrome app window (`--app=`), else the default browser; `--no-open`
skips that. The browser is given a one-use `/launch/<code>` link (valid two minutes) that answers
with a page moving on to `/#token=…`, so the token never sits on a browser command line that other
local processes can read. A used or expired launch link answers 404.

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

**Rooms service.** `FLEDGE_ROOM_SERVICE` names the live rooms service to join interviews through
(an origin). Unset by default; see Live interview rooms.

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

**Shell tabs.** A shell tab runs `FLEDGE_SHELL` when it is set (a path, or a name found on
`PATH`). Otherwise it runs PowerShell 7 if installed, else Windows PowerShell, on Windows, and
`$SHELL` (else `/bin/bash`) elsewhere. Commands are recorded in PowerShell, bash and zsh; any
other shell opens unrecorded and the tab says so.

## Errors

Every non-2xx response has this body:

```json
{ "error": { "code": "session_not_found", "message": "No session 3f2c….", "details": [] } }
```

`details` appears only for `bad_request` validation failures (zod issues) and `invalid_task`.

| Status | Codes |
| --- | --- |
| 400 | `bad_request`, `workspace_not_found`, `not_a_git_repo`, `invalid_task`, `no_task`, `no_test_command`, `path_outside_workspace`, `tool_not_installed`, `invalid_bundle`, `room_code_malformed`, `room_service_missing`, `room_service_invalid` |
| 401 | `unauthorized` |
| 403 | `forbidden` (Host or Origin) |
| 404 | `not_found`, `session_not_found`, `file_not_found`, `terminal_not_found`, `task_not_found`, `note_not_found`, `room_code_invalid` |
| 405 | `method_not_allowed` |
| 409 | `session_ended` (writes, tests and terminals on an ended session), `session_recording` (deleting a session that still records), `room_busy`, `room_wrong_phase`, `room_consent_mismatch`, `room_consent_refused` |
| 413 | `payload_too_large` (8 MB API bodies, 20 MB for `POST /api/bundles/inspect`), `file_too_large` (files over 1 MB) |
| 429 | `room_rate_limited` (`details.retryAfterMs` says how long to wait) |
| 500 | `internal` |
| 502 | `room_service_error` (the rooms service could not be reached or answered something unusable) |

## Routes

### Health, tools, MCP info

- `GET /api/health` (no token) → `HealthResponse` `{ ok: true, name: "fledge", version, apiVersion: 1 }`
- `GET /api/tools` → `{ tools: ToolInfo[] }`, one per terminal kind in the order `claude`,
  `codex`, `gemini`, `shell`: `{ kind, label, installed, version, recorded, installCommand,
  installUrl }`. `version` is the first line of `<tool> --version` or null; `recorded` says
  whether Fledge records the tool's actions (only Claude Code today). For a tool that is not
  installed, `installCommand` is the official install command as text (Fledge never runs it) and
  `installUrl` its official install page; both are null when the tool is installed. Cached for
  one minute; `GET /api/tools?refresh=1` checks again now (after the user installed a tool).
- `GET /api/mcp` → `{ url, token, tools }` for configuring an outside MCP client.

### Sessions

- `POST /api/sessions` `{ workspaceRoot, title?, provider?, model? }` → 201 `SessionDetail`.
  `workspaceRoot` is an absolute folder inside a git work tree. Fledge reads
  `fledge.task.json` there and snapshots it into the session (later edits to the file change
  nothing), records the starting HEAD, and snapshots the workspace files for later diffs.
  Errors: `workspace_not_found`, `not_a_git_repo` (with a message telling the user to run
  `git init`), `invalid_task`.
- `GET /api/sessions?limit=50` → `{ sessions: SessionSummary[] }`, newest first, limit 1 to 500.
- `GET /api/sessions/:id` → `SessionDetail` (a `SessionSummary` plus `task` and `branch`, the
  branch checked out at session start, null on a detached HEAD).
- `POST /api/sessions/:id/end` → `SessionDetail`. Runs a final ground-truth pass, kills the
  session's terminals and appends `session.end`. Ending twice returns the ended session.
- `DELETE /api/sessions/:id` → `{ sessionId, deleted: true }`. Removes an ended session for good:
  its events, notes, workspace snapshots and its files under `FLEDGE_HOME/sessions/<id>`, in one
  database transaction (the files right after). 409 `session_recording` while it still records:
  end it first. The workspace folder itself is never touched.
- `DELETE /api/sessions` `{ confirm: "delete all my Fledge data" }` (exactly that text,
  `DELETE_ALL_CONFIRMATION`) → `{ deletedSessions }`. Kills the terminals of recording sessions,
  then deletes every session as above and everything under `FLEDGE_HOME/sessions`. Practice
  workspaces and any other workspace are the user's own files and stay. Any other body is a
  `bad_request`.
- `GET /api/sessions/:id/task` → `{ task: Task | null }`.
- `GET /api/sessions/:id/events?afterSeq=-1&limit=500` → `{ events, nextAfterSeq }`. Pages in
  seq order; pass `nextAfterSeq` as `afterSeq` for the next page; null means the end. Limit 1 to 2000.
- `GET /api/sessions/:id/verify` → `{ sessionId, checked, firstBrokenSeq, ok }`, re-hashing the log.
- `GET /api/sessions/:id/report` → `Report`, computed on request (see below).

`SessionSummary` fields: `id`, `title`, `workspaceRoot`, `workspaceName` (the folder name, for
display), `provider` (the agent picked at creation, only a starting choice), `agents` (the agents the
log shows, `[{ provider, acted }]` in order of first appearance, from `agentsInLog`: `acted` when
the log holds the agent's own activity, false when its terminal was only opened), `model`, `createdAt`,
`firstActivityAt` (first event after `session.start`; null before), `endedAt`, `status`
(`recording` | `ended`), `eventCount`, `lastSeq`, `hasGap`, `startHeadSha`, `taskId`, `taskTitle`.
A time-limit countdown can use `task.timeLimitMinutes` from `createdAt` or `firstActivityAt`.

`Task`: `{ id, title, instructions, summary, kind, difficulty, stack, checklist: string[],
testCommand: string | null, timeLimitMinutes: number | null }`. `summary` (one line), `kind`
(`feature` | `bugfix` | `review` | `debug`), `difficulty` (`easy` | `medium` | `hard`) and `stack`
are optional in `fledge.task.json` and null when absent, also for sessions recorded before these
fields existed. In the file, `stack` may be a string or a list of strings; `Task.stack` is always
one string, a list joined with `", "` (`["JavaScript", "Node.js"]` becomes `"JavaScript, Node.js"`).

### Workspaces and practice tasks

- `POST /api/workspaces/inspect` `{ path }` → `InspectWorkspaceResponse` `{ path, exists,
  isGitRepo, branch, task, problem }`: a preview of what `POST /api/sessions` would do with that
  folder, without creating anything. `problem` is null when a session can start there, otherwise
  `{ code, message, details? }` with the code session creation would answer:
  `workspace_not_found`, `not_a_git_repo` or `invalid_task` (`details` holds the zod issues). The
  response is 200 in all three cases; only a malformed body is a 400. `task` is null when the
  folder has no task file or an invalid one.
- `GET /api/tasks/library` → `{ tasks: LibraryTask[], skipped }`. Lists the practice tasks bundled
  under `examples/tasks/*/fledge.task.json`, sorted by folder: `{ id, folder, task }` with `id` the
  task's own id. Folders with a missing or invalid task file are left out of `tasks` and listed in
  `skipped` as `{ folder, reason }`; a duplicate id keeps the first folder.
- `POST /api/tasks/library/:id/workspaces` (no body) → 201 `{ taskId, workspaceRoot }`. Copies the
  task folder to `~/Fledge/practice/<task-id>-<timestamp>` (`FLEDGE_PRACTICE_DIR` overrides the
  parent folder), runs `git init` and makes one commit, so `workspaceRoot` can go straight into
  `POST /api/sessions`. Writes nothing outside that folder. 404 `task_not_found`.

### Candidate notes

The candidate's own notes on their session, while it records or after it ended. Notes live in
their own table, not in the event log, so they can change and are not covered by the hash chain.
`CandidateNote`: `{ id, sessionId, seq, text, createdAt, updatedAt }`; `seq` ties a note to an
event, null for the whole session. `text` is trimmed, 1 to 2,000 characters.

- `GET /api/sessions/:id/notes` → `{ notes: CandidateNote[] }`, oldest first.
- `POST /api/sessions/:id/notes` `{ text, seq? }` → 201 `CandidateNote`. A `seq` that is not an
  event of the session is a `bad_request`.
- `PATCH /api/sessions/:id/notes/:noteId` `{ text?, seq? }` → `CandidateNote`; omitted fields are
  kept, `seq: null` detaches the note. 404 `note_not_found`.
- `DELETE /api/sessions/:id/notes/:noteId` → the deleted `CandidateNote`. 404 `note_not_found`.

### Report bundles (export and verification)

- `GET /api/sessions/:id/bundle` → `ReportBundle` `{ format: "fledge.bundle", formatVersion: 1,
  exportedAt, session: SessionDetail, events: FledgeEvent[], report: Report, notes, headHash }`:
  one JSON document holding the session (summary, task, branch), every event in seq order, the
  report, the notes and the hash of the last event. The bundle never carries the absolute
  workspace path: `session.workspaceRoot` and `report.session.workspaceRoot` hold the folder name
  (as `workspaceName` does). Events of sessions recorded before path scrubbing (see Events) keep
  the paths they were recorded with. Sent with
  `content-disposition: attachment; filename="fledge-<task or session>-<date>.fledge.json"`.
  A session recorded in a live interview room also gets a `witness` section: `{ format:
  "fledge.witness", v: 1, receipts, certificate }`, every receipt the rooms service signed, in seq
  order, and its certificate (null if none arrived), as in
  [room-protocol.md 14.4](room-protocol.md#144-the-bundles-witness-section). Any other session's
  bundle has no `witness` member and is exactly as before.
- `POST /api/bundles/inspect` with a `ReportBundle` as the body (up to 20 MB) →
  `InspectBundleResponse` `{ verified: { chainOk, firstBrokenSeq, checked, reportMatches },
  session, report, events, notes, bundledScoringVersion }`. Stores nothing. The server re-hashes
  the bundled events (seqs from 0, each `prev` the previous `hash`, each `hash` recomputed, every
  event of the bundled session) and checks `headHash` is the last event's hash; a `headHash`
  mismatch alone reports `firstBrokenSeq` as the last seq. It then recomputes the report from the
  bundled events with its own scoring code and returns that report (with the bundled notes);
  `reportMatches` compares it with the bundled report on scoring version, overall score, band,
  evidence, skills, metrics, key moments and tool use. A bundle from another scoring version never
  matches; `bundledScoringVersion` says which version made it. The returned report withholds all
  scores when the chain is broken (see Report). `reportMatches` then still answers "do the
  bundled report's numbers follow from the bundled events": it compares the bundled report with
  the scores this copy computes from those events, ignoring the chain, unless the bundled report
  itself already records a broken chain, in which case it is compared with the score-withheld
  report. So a bundle whose events were edited but whose report was left alone shows
  `chainOk: false, reportMatches: false`, and one where both were edited consistently shows
  `chainOk: false, reportMatches: true`. Errors: 400 `invalid_bundle` (not
  JSON or not a bundle; `details` holds zod issues), 413 `payload_too_large` over 20 MB.
  A verified chain shows the log was not edited after it was written; it cannot show the log was
  not fabricated, since it is recorded on the candidate's machine (`selfRecorded`).
  A `witness` section is checked too, and the result is the returned report's `trust` (see
  Report). It is checked with the witness keys pinned in this copy of Fledge, and with the keys of
  any rooms service this copy has joined through (fetched then and kept with that session). Keys
  in the bundle itself are never trusted. A malformed witness section does not make the bundle
  unreadable; it makes the log self-recorded. Checking a bundle contacts no network host.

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
  (null for binary files, files over 1 MB, secret files, and after the session ended, when Fledge
  drops its copies of the files). `changedBy` lists who the log says edited the file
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
  → 201 `TerminalInfo` `{ id, sessionId, kind, title, pid, cols, rows, status, exitCode, createdAt,
  commandCapture }`.
  Defaults 120 x 32. `claude` runs `claude --settings <file>` with Fledge's recording hooks (no user
  or project Claude config is touched); `shell` runs PowerShell on Windows (pwsh if installed) or
  `$SHELL` elsewhere. Records a `tool.call` with `tool: "launch:<kind>"`, source `user` and
  `data.terminalId` set to the new terminal's id.
  Errors: `tool_not_installed`, `session_ended`.

  **Commands typed in a shell tab.** Fledge starts its own shell tabs with a prompt hook, passed on
  the command line (the user's profile files are never changed), that reports each finished
  command through a private escape sequence. The server removes those sequences from the output,
  so the user never sees them. Each command becomes a `command.run` with source `user`,
  `provider: null`, `data.terminalId`, the exit code and the command's output (escape codes
  removed, last 16 KB). A recognised test command also records a `test.run`, and a commit a
  `git.commit`, both with `origin: "user"`. Supported: Windows PowerShell 5.1 and PowerShell 7 on
  Windows, bash and zsh elsewhere. `TerminalInfo.commandCapture` says whether it works in a tab:
  `pending` until the shell first reports in, `active` once it has, `unavailable` when the shell
  could not be integrated (another shell, or no report within 20 seconds); then only file changes
  and commits are seen there, as before. It is null for agent terminals, whose commands come from
  the agent's own hooks. Poll `GET /api/sessions/:id/terminals` to see `pending` change.
- `GET /api/sessions/:id/terminals` → `{ terminals: TerminalInfo[] }`.
- `DELETE /api/sessions/:id/terminals/:terminalId` → `TerminalInfo`; kills the process.
  Exited terminals stay listed with `status: "exited"`.

### Live interview rooms

The candidate's side of a live interview ([room-protocol.md](room-protocol.md)). One room at a
time. Fledge contacts no network host for rooms until `POST /api/room/join`, and then only the
service named in that call or in `FLEDGE_ROOM_SERVICE` (an origin: `https://host[:port]`, or
`http://` on `localhost`, `127.0.0.1` or `[::1]` for local development). There is no default
service. Every route answers the current `RoomView` (in `packages/core/src/api.ts`); `/ws/room`
pushes it on every change.

- `GET /api/room` → `RoomView`. `phase: "idle"` when there is no room.
- `POST /api/room/join` `{ code, displayName, service? }` → `RoomView` (phase `connecting`, soon
  `waiting`). Fledge normalises the code first (400 `room_code_malformed` if it cannot be one),
  fetches the service's published witness keys, and calls the service's `POST /v1/join`. Errors:
  400 `room_service_missing` (no service given or set), 400 `room_service_invalid` (not an allowed
  origin), 404 `room_code_invalid`, 429 `room_rate_limited`, 502 `room_service_error`, 409
  `room_busy` (already in a room that has not ended). `displayName` is 1 to 64 characters, no
  control characters, no space at either end. Joining shares nothing but the code, the name and
  Fledge's version.
- `POST /api/room/consent` `{ descriptorHash }` → `RoomView` (phase `live`). Send the
  `consent.descriptorHash` of the descriptor the screen showed. 409 `room_consent_mismatch` when a
  newer descriptor has replaced it (show the new one), 409 `room_consent_refused` when Fledge
  refuses this descriptor (`consent.refused` says why), 409 `room_wrong_phase` outside phase
  `consent`. On success Fledge creates a new git workspace under the practice folder
  (`<practice>/interview-<company>-<time>/`, holding a `fledge.task.json` made from the
  descriptor's task text), starts a new session there (seq 0 `session.start`, seq 1 `room.joined`
  with the descriptor and its hash), and only then starts sharing. The session is an ordinary
  session for every other route (terminals, files, tests, notes, report).
- `POST /api/room/decline` `{ reason? }` → `RoomView` (phase `ended`, `ended.reason: "declined"`).
  Phase `consent` only. Nothing is shared; the room ends for everyone.
- `POST /api/room/pause` → `RoomView` (phase `paused`). Records `room.paused`; from then on only
  each event's hash goes to the room. Phase `live` only.
- `POST /api/room/resume` → `RoomView` (phase `live`). Sends the content of everything recorded
  while paused, then records `room.resumed`. Phase `paused` only.
- `POST /api/room/leave` `{ reason? }` → `RoomView`. In the waiting room: leaves it (phase
  `ended`, reason `left_waiting`). Admitted but not consented: ends the room, nothing shared. Live
  or paused: ends the interview for everyone (`candidate_left`): Fledge records `room.ended` and
  ends the session, sends the rest of the log and waits for the certificate (phase `ending`, then
  `ended`). `POST /api/sessions/:id/end` on the room's session does the same as leave.
- `POST /api/room/dismiss` → `RoomView` (phase `idle`). Clears an `ended` room, or stops waiting
  in `ending` for a certificate that has not come (the session stays, without a certificate).

`RoomView` fields: `phase`; `defaultService` (`FLEDGE_ROOM_SERVICE` as configured, or null, in every
phase, so a join screen can show it); `service` (`origin`, `name` from the descriptor, `keysPinned`,
`keysProblem`); `interviewId`, `participantId`, `displayName`; `company` (`{ name }`, all a
waiting candidate learns); `serviceState` (the room's state as the service last said); `consent`
(`{ descriptor, descriptorHash, receivedAt, refused, warnings }`); `roster` (`{ version,
participants: [{ id, role, displayName, connected }], acknowledgedVersion }`); `rosterChanges`
(who joined or left since consent); `timer` (`{ endsAt, from, sentAt }`); `questions` and
`snippets` (`{ messageId, from, text, sentAt, seq }`, snippets also `language`); `fileViews` (`{
view, path, by, status, at, seq }`); `pause` (`{ since, eventsWhilePaused }` or null);
`connection` (`{ status, attempt, nextAttemptAt, lastCloseCode }`); `witness` (`{ sessionId,
lastSeq, sentThroughSeq, receiptsThroughSeq, contentPending, certificate }`); `session` (`{ id,
workspaceRoot }`); `ended` (`{ reason, by, at, message }`); `lastError` (`{ code, message, at }`);
`updatedAt`.

What Fledge does with what the room sends, without asking the user: it answers pings; it records
and shows questions, snippets and timer changes (a snippet is never applied, typed or copied by
Fledge, and a timer reaching zero does nothing); it records and acknowledges roster changes; it
answers file requests under the sharing rules (only files git would track, never secret-named
ones, at most 1 MB, text only, secrets redacted), recording each one as `room.file_viewed`; it
records the end. It refuses every other message type.

**What the room screens must handle.** Every `phase`, and within them:

- `joining`, `connecting`: a spinner; the join call can fail with the errors above.
- `waiting`: only `company.name`; say the interviewer must let them in. Leave is possible.
- `consent`: `consent` null for a moment, then the descriptor. Show every field: company,
  and next to its name `company.verification` (DNS: the domain; by hand: that the service says
  so, with the domain if any; unverified: that nobody checked), always as the service's statement
  and, when `service.keysPinned` is false, as the claim of a service Fledge does not know;
  service name and origin, everyone in `descriptor.participants` with their role, what is shared
  (`shared.workspaceFiles` decides whether interviewers may open files), `retentionDays`, the
  task, the agent policy. Show every `warnings` entry (for now always the unknown-keys warning).
  If `refused` is set, show it and offer only leave. If a new descriptor arrives (the
  `descriptorHash` changes, usually because someone joined or the verification changed), show the change. Consent sends the
  shown hash; decline and leave are always possible.
- `starting`: a short wait while the workspace and session are made.
- `live`: the session's own screens, plus the room: roster with changes called out
  (`rosterChanges`), questions, snippets with a copy button and a warning not to run what they
  do not understand, the timer as a countdown (it enforces nothing), files viewed, pause and
  leave. Tell the candidate before pausing that pause is not off the record.
- `paused`: what staff can and cannot see; resume and leave.
- `connection.status` in any phase: `reconnecting` (with `nextAttemptAt`): work goes on and is
  sent later, arriving late; `closed`.
- `ending`: sending the rest of the log and waiting for the certificate; `dismiss` stops waiting.
- `ended`: `ended.message` and `ended.reason` (`interviewer_ended`, `candidate_left`, `expired`,
  `service_ended`, `denied`, `declined`, `left_waiting`, `stopped` when witnessing stopped, `lost`
  when the room refused the connection). A `stopped` room keeps its session recording on this
  machine; the candidate can carry on or end it. `witness.certificate` says whether a certificate
  came. Dismiss returns to idle; join may start a new room.
- `lastError` at any time: show it without blocking.
- The report's `trust` once the session has ended.

## WebSockets

Messages are JSON text frames.

### `/ws/sessions/:id/events?afterSeq=-1`

Server to client only (`EventStreamMessage`):

- `{ "type": "event", "event": FledgeEvent }`: every event after `afterSeq`, in seq order, first
  the backlog, then live as events are appended.
- `{ "type": "ready", "lastSeq": number | null }`: sent once, after the backlog.

To resume after a disconnect, reconnect with `afterSeq` set to the last seq you received.
Ending the session arrives as a `session.end` event; the socket stays open.

### `/ws/room`

Server to client only (`RoomStreamMessage`): `{ "type": "room", "room": RoomView }`, first on
connect, then after every change to the room (coalesced, at most one per event-loop turn). The
client sends nothing. It always carries the whole view, so a client that reconnects needs nothing
else.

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

Every event: `{ v: 1, session, seq, ts, source: "agent" | "user" | "system" | "recorder" | "room",
type, provider: string | null, data, prev, hash }`. `seq` starts at 0 for `session.start`; `prev` is the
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
| `test.run` | `{ itemId, command, passed, failed, ok, runner, origin: "agent" \| "app" \| "mcp" \| "user" }` |
| `git.commit` | `{ sha, message, filesChanged, origin: "agent" \| "detected" \| "user" }` |
| `room.joined` | `{ interviewId, service, participantId, consentHash, consent }` (`consent.company.verification` is absent in logs recorded before it existed: "not stated", not "unverified") |
| `room.participant` | `{ change: "joined" \| "left", participant, rosterVersion }` |
| `room.question` | `{ messageId, from, text }` |
| `room.snippet` | `{ messageId, from, text, language }` |
| `room.timer` | `{ messageId, from, endsAt }` |
| `room.paused` | `{}` |
| `room.resumed` | `{ pausedMs, eventsWhilePaused }` |
| `room.file_viewed` | `{ view: "tree" \| "file", path, by, status }` |
| `room.ended` | `{ reason, by }` |

The `room.*` types (source `room`) record a live interview room and are written only in a room
session ([room-protocol.md](room-protocol.md), and Rooms below). `from`, `by` and `participant` are
`{ id, role, displayName }`. Scoring ignores them, and they never set `firstActivityAt`.

For a timeline: `tool.call` with `kind: "approval"` is a permission prompt; `tool.call` with a
`tool` starting `launch:` is the user opening a terminal; `tool.result.approval.latencyMs` is how
long the user took to approve. Events with the same `itemId` belong to one tool use.

**Paths.** Before an event is hashed, every text in its `data` has the absolute workspace path
replaced by `<workspace>` (either slash style, any case of the drive letter, also inside JSON
text) and the home folder by `~`, so the log does not carry the OS user name. A text that is
exactly a path inside the workspace (a tool's `file_path`, say) becomes workspace-relative with
forward slashes, like `file.edit.path`. `session.start.data.workspaceRoot` is `<workspace>`; the
absolute path stays only in the session record, which the server needs to run git, tests and
terminals, and is never exported. Sessions recorded before this change keep their absolute paths.

**Secret files.** Fledge never keeps the content of files whose names mark them as secrets
(`.env`, `.env.*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_rsa*`, `id_ed25519*`, `*.keystore`,
`credentials*`, `secrets.*`). A change to one is still recorded as a `file.edit` with line counts,
but `diff` is null, also for agent edits. Every other diff passes the same secret redaction as all
event text. When a session ends, Fledge drops its stored copies of workspace files; only hashes
remain.

**When hand edits and commits are recorded.** A `file.edit` with `actor: "human"` from a change
made outside the built-in editor is recorded right before the `command.run` of the shell tab
command that made it, or within about three seconds of a save anywhere else (Fledge watches the
workspace while the session records; without a watcher it looks every 15 seconds), and always at
the end of an agent turn and of the session. Its `ts` is when Fledge noticed it. While an agent
edit tool is changing a file, or an agent shell command runs, Fledge leaves those changes to the
agent's own hooks. HEAD is checked after every shell tab command and every agent shell command,
and when `.git` shows a branch moved: a commit the log does not hold is recorded then, with origin
`user` (shell tab) or `agent` (agent command) when that command line ran `git commit` (however git
was invoked), else `detected`.

**Terminal attribution.** Events recorded from a Claude terminal's hooks, and every `launch:`
`tool.call`, carry `data.terminalId`: the `TerminalInfo.id` of the terminal that produced them, so
a UI can show each agent tab's own state. Events from elsewhere (the editor, the app's test
button, MCP, the recorder's own git and file checks, and sessions recorded before this field)
have no `terminalId`.

## Report

`GET /api/sessions/:id/report` returns `Report`: `session`, `scoringVersion` (`0.3.0`),
`overallScore` (0 to 100 or null), `band` (`strong` | `good` | `borderline` | `weak` | null),
`evidence` (`{ sufficient, reasons: string[] }`), `notes` (`CandidateNote[]`), `skills` (six, in
display order, each `{ key, label, score | null, weight, evidence[] }`), `metrics` (`{ key, label,
value, unit: "count" | "percent" | "seconds" | "boolean", detail }`), `keyMoments` (`{ seq, ts,
kind: "strength" | "concern" | "neutral", title, detail }`, link them to events by `seq`),
`toolUse` (`{ label, share }`), `agents` (as in `SessionSummary`, recomputed from the events, so a
bundle's report names what its log shows), `chain` (`{ checked, firstBrokenSeq, reason }`), `trust`,
`selfRecorded` and `generatedAt`.

**Trust.** `trust` is `{ level, reasons, caveats, failure, signedBy }` from `assessTrust`
([room-protocol.md 17](room-protocol.md#17-trust-levels)). `level` is `self-recorded` for every
session recorded outside a live room, and for a room session whose witness does not verify (then
`failure` is `{ code, seq, message }`, the first check that failed). `witnessed` means a rooms
service whose keys are pinned in this copy of Fledge signed for every event as it arrived.
`witnessed-unknown-service` means the same but with keys fetched from a service the user chose;
`signedBy.origin` names it and `reasons` say plainly that anyone can run such a service. `hosted` is
reserved. `reasons` and `caveats` are plain sentences to show as they are (late events, pauses,
dropped connections, clock differences). `selfRecorded` is true exactly when `level` is
`self-recorded`. None of the levels means the work was done as shown. A null score means the session gave nothing to measure it by, or its log
failed verification (below); the overall score needs at least two measured skills.
`code_quality` is always null for now.

**Broken log.** When re-hashing the log finds an altered, missing or reordered event
(`chain.firstBrokenSeq` is not null), the report carries no score anywhere: `overallScore`,
`band` and every skill's `score` are null, and `chain.reason` names the first altered event in
plain words, for example "Event 12 was changed, removed or reordered after it was recorded, so
the log cannot be trusted and this report gives no score." `chain.reason` is null when the chain
holds. This applies to `GET /api/sessions/:id/report`, the report in an exported bundle, the
report `POST /api/bundles/inspect` returns, and the MCP `fledge_get_report` tool. Skill evidence,
metrics, key moments, tool use and `evidence` are still computed from the log as it stands, to
help find what changed; they describe an untrusted log. Tell a broken log apart from too little
evidence by `chain.firstBrokenSeq` (or `chain.reason`), not by `evidence.sufficient`, which only
reflects the minimum evidence rule.

**Minimum evidence.** A session too thin to judge gets no overall score: `evidence.sufficient` is
false and `overallScore` and `band` are null, while skills, metrics and key moments are still
returned. It is insufficient when it has fewer than 2 prompts, under 5 minutes between the first
and the last activity (events other than `session.start` and `session.end`), or no file edits at
all, by an agent or by hand. Each failed rule adds one plain sentence to `evidence.reasons`. The
thresholds live in `packages/core/src/analysis/calibration.ts`.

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
