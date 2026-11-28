# Privacy and data

The free version of Fledge runs entirely on your machine. There is no Fledge server, no account
and no telemetry. This page lists exactly what is recorded, where it is kept, what can leave your
machine and how to delete it.

## What is recorded

During a session Fledge writes an event log. Each event has a time, a type and data:

| Event | What it holds |
| --- | --- |
| Session start | The title, the workspace folder's full path, the agent, the task as it was at the start, the branch and the starting commit |
| Prompt | The full text of each prompt you sent to Claude Code |
| Agent reply | The text of Claude Code's final reply at the end of each turn |
| Tool call and result | Each tool Claude Code used, its input and its output (for example a file it read or a search it ran), and how long you took to approve it |
| File edit | The path and the diff of each change, marked as made by the agent or by you |
| Command | Each shell command Claude Code ran, its exit code and its output |
| Test run | The test command, pass and fail counts, and who ran it (the agent, the app's Run tests button, or a reviewer's tool) |
| Commit | The commit hash, its subject line and the number of files changed |
| Terminal opened | Which kind of terminal you opened (Claude Code, Codex, Gemini or a shell) |
| Session end | Why it ended |

Beside the log, Fledge keeps:

- **Workspace snapshots**: a copy of every file in the workspace that git would track (committed
  or not, but not `.gitignore`d files and not `node_modules`), taken at the start and updated as
  the session goes on. Fledge diffs against these to notice your hand edits. Files over 1 MB are
  kept as a hash only.
- **Your notes** on the session, which you can edit or delete at any time.

Codex CLI and Gemini CLI terminals, and plain shell terminals, are not recorded beyond the fact
that you opened them, the file changes they caused and any commits.

## What is never collected

- No webcam, microphone or screen capture.
- No keystroke logging. What you type in a terminal goes to the program running there and is not
  stored. Terminal output is kept in memory (the last 256 KB per terminal) so the screen can be
  redrawn, and is gone when Fledge stops.
- Nothing about other windows, other applications, your browser or your clipboard.
- No usage analytics, crash reports or identifiers sent anywhere.

## Where it is stored

| What | Where |
| --- | --- |
| Event log, sessions, snapshots, notes | `~/.fledge/fledge.sqlite` (plus `fledge.sqlite-wal` and `fledge.sqlite-shm` beside it) |
| Claude Code hook settings for each session | `~/.fledge/sessions/<session id>/claude-settings.json` |
| Practice workspaces | `~/Fledge/practice/<task>-<time>/` |
| Exported report files | Wherever you save them |

On Windows `~` is your user folder, such as `C:\Users\<you>`. Set `FLEDGE_HOME` to move the first
two, and `FLEDGE_PRACTICE_DIR` to move practice workspaces. Your own workspace folders stay where
they are; Fledge only writes to them when you save in its editor.

## What leaves your machine

Fledge itself sends nothing. Its server listens on `127.0.0.1` only, so other computers on your
network cannot reach it, and it refuses browser requests from other websites.

Two things can still leave your machine:

- **Your agent tools.** Claude Code and any other agent you run talk to their own providers under
  your own account and their own terms. Fledge does not change what they send.
- **Report files you export.** An exported file contains the whole session: the workspace folder's
  full path (which often includes your user name), the task, every event listed above (prompts,
  agent replies, tool output, diffs, command output), the report and your notes. It does not
  contain the workspace snapshots. Read it before you send it; it is a plain JSON file.

A local MCP endpoint lets an agent on your own machine read your sessions and reports. It needs a
token that Fledge creates fresh at every start (or that you fix with `FLEDGE_MCP_TOKEN`). The
token is never given to the programs you run inside a session.

## How secrets are stripped

Before an event is written, every text field in it is checked against a short list of patterns
and matches are replaced with `[REDACTED]`:

- private key blocks (`-----BEGIN ... PRIVATE KEY-----`);
- `Bearer` and `Basic` authorization values;
- API keys shaped like `sk-...` (including `sk-ant-` and `sk-proj-`), GitHub tokens (`ghp_`,
  `gho_`, `github_pat_` and similar), AWS access key ids (`AKIA`, `ASIA`), Slack tokens (`xox..-`),
  Google API keys (`AIza...`) and Stripe-style keys (`sk_live_`, `pk_test_` and similar);
- `api_key=`, `secret=`, `token=`, `password=` and similar assignments whose value is at least 12
  characters long and contains a digit.

Every text field is also cut at 16 KB.

The limits are real:

- The patterns are deliberately narrow so they do not rewrite ordinary code. A short password, a
  password without a digit, or a key in a format not listed will be recorded as is.
- Workspace snapshots are not redacted. A secret in a tracked file is copied into the database
  (but not into exported files). Keep secrets in `.gitignore`d files such as `.env`.
- Redaction cannot be undone, and it cannot reach back into a provider: if you paste a secret into
  a prompt, your agent's provider has already received it.

The safest rule: do not use real credentials in a Fledge session.

## How the log is protected

Each event includes a hash of its own content and the hash of the event before it, and the
database refuses to change or delete events. When a report is made, and when an interviewer opens
an exported file, Fledge recomputes every hash.

A passing check shows the log was not edited after it was written. It does not show that the
session happened the way it looks: the log is recorded on the candidate's own machine, and someone
who controls that machine could produce a log of work they did not do. That is why every report
is labelled self-recorded.

## Deleting data

- **A note**: delete it from the report.
- **A practice workspace**: delete its folder under `~/Fledge/practice`.
- **An exported report**: delete the file, and ask anyone you sent it to to delete their copy.
- **One session**: not possible yet. The log is append-only by design, and Fledge has no delete
  button for whole sessions so far.
- **Everything**: stop Fledge (Ctrl+C in its window), then delete the `~/.fledge` folder. This
  removes every session, report and note for good. Delete `~/Fledge/practice` too if you used
  practice tasks.
