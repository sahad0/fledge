# Privacy and data

The free version of Fledge runs entirely on your machine. There is no Fledge server, no account
and no telemetry. This page lists exactly what is recorded, where it is kept, what can leave your
machine and how to delete it.

## What is recorded

During a session Fledge writes an event log. Each event has a time, a type and data:

| Event | What it holds |
| --- | --- |
| Session start | The title, the workspace (as `<workspace>`), the agent, the task as it was at the start, the branch and the starting commit |
| Prompt | The full text of each prompt you sent to Claude Code |
| Agent reply | The text of Claude Code's final reply at the end of each turn |
| Tool call and result | Each tool Claude Code used, its input and its output (for example a file it read or a search it ran), and how long you took to approve it |
| File edit | The path and the diff of each change, marked as made by the agent or by you |
| Command | Each command Claude Code ran or you typed in a Fledge shell tab, its exit code and its output (the last 16 KB) |
| Test run | The test command, pass and fail counts, and who ran it (the agent, you in a shell tab, the app's Run tests button, or a reviewer's tool) |
| Commit | The commit hash, its subject line and the number of files changed |
| Terminal opened | Which kind of terminal you opened (Claude Code, Codex, Gemini or a shell) |
| Session end | Why it ended |
| Room events | Only in a live interview room (Fledge for Teams, specified in [room-protocol.md](room-protocol.md) but not built yet): what you consented to, who joined or left, questions, snippets and timer changes from the interviewer, when you paused sharing, which files an interviewer viewed, and when the room ended |

**Paths.** Before an event is stored, your workspace folder's full path is replaced with
`<workspace>` and your home folder with `~` everywhere in it, and a path inside the workspace
becomes a relative one such as `src/cart.js`. So the log does not carry your user name. The full
path stays only in the session's own record on your machine, because Fledge needs it to run git,
tests and terminals there. Sessions recorded before this was added keep the full paths they were
recorded with.

**Secret files.** Files whose names mark them as secrets never have their content kept: `.env`
and `.env.*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.keystore`, `id_rsa*`, `id_ed25519*`,
`credentials*` and `secrets.*`. A change to one is recorded with its line counts but no diff, and
when the agent reads or writes one, the content in the tool's input and output is replaced with
`[secret file content withheld]`. Only the file name decides this: a secret in a file with an
ordinary name is treated like any other text.

Beside the log, Fledge keeps:

- **Workspace copies** while a session records: a copy of every file in the workspace that git
  would track (committed or not, but not `.gitignore`d files and not `node_modules`). Fledge diffs
  against these to notice your hand edits. Secret files are kept as a hash of each line, never
  their content, and files over 1 MB as a single hash. When the session ends, all copies are
  dropped and only the hashes remain.
- **Your notes** on the session, which you can edit or delete at any time.

Codex CLI and Gemini CLI terminals are not recorded beyond the fact that you opened them, the file
changes they caused and any commits.

**Shell tabs.** Fledge starts its own shell tabs with a small prompt hook, passed on the command
line, that reports each command you run when it finishes: the command line, its exit code and its
output. Your profile files are never changed. This works in Windows PowerShell,
PowerShell 7, bash and zsh. If Fledge cannot hook a shell (fish or cmd, for example), the tab
says so, and only file changes and commits are seen there. Anything a command prints is recorded,
so do not print secrets in a shell tab.

In bash, Fledge reads each command from the shell's history, so inside a Fledge tab it makes
history take every command, including a repeated one or one typed with a leading space. When your
own `HISTCONTROL` would have left such a command out, Fledge removes it from the history again
once it has recorded it, so your history file ends up as you set it. The command is still in the
session log: a leading space does not hide a command from Fledge.

## What is never collected

- No webcam, microphone or screen capture.
- No keystroke logging. What you type goes to the program in the terminal; in a shell tab Fledge
  records the finished command line, not the keys you pressed. The terminal screen is kept in
  memory (the last 256 KB per terminal) so it can be redrawn, and is gone when Fledge stops.
- Nothing from terminals outside Fledge, other windows, other applications, your browser or your
  clipboard.
- No usage analytics, crash reports or identifiers sent anywhere.

## Where it is stored

| What | Where |
| --- | --- |
| Event log, sessions, workspace copies, notes | `~/.fledge/fledge.sqlite` (plus `fledge.sqlite-wal` and `fledge.sqlite-shm` beside it) |
| Claude Code hook settings and shell hook files for each session | `~/.fledge/sessions/<session id>/` |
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
  name (not its full path), the task, every event listed above (prompts, agent replies, tool
  output, diffs, command output), the report and your notes. It does not contain the workspace
  copies. In a session recorded before path replacement was added, the events still hold the full
  paths, which often include your user name. Read the file before you send it; it is plain JSON.

A printed report holds the same report you see, without the app's top bar and editing controls.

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
- Secret files are recognised by name only. A secret kept in, say, `config.json` is copied into
  the workspace copies while the session records, and any diff or command output that shows it
  goes into the log unless one of the patterns above catches it.
- Redaction cannot be undone, and it cannot reach back into a provider: if you paste a secret into
  a prompt, your agent's provider has already received it.

The safest rule: do not use real credentials in a Fledge session.

## How the log is protected

Each event includes a hash of its own content and the hash of the event before it, and the
database refuses to change or delete single events. When a report is made, and when an interviewer
opens an exported file, Fledge recomputes every hash. A report whose log fails the check shows no
score.

A passing check shows the log was not edited after it was written. It does not show that the
session happened the way it looks: the log is recorded on the candidate's own machine, and someone
who controls that machine could produce a log of work they did not do. That is why every report
is labelled self-recorded.

## Deleting data

- **A note**: delete it from the report.
- **One session**: once it has ended, delete it from the session list or its report. This removes
  its events, notes, workspace hashes and its files under `~/.fledge/sessions`. A session that is
  still recording has to be ended first. Single events inside a session can never be edited or
  removed; a session goes as a whole.
- **Everything**: under "Your data" on the home page, delete all sessions after typing a
  confirmation word. This ends any recording terminals and removes every session with its log,
  report and notes, and all session files.
- **A practice workspace**: delete its folder under `~/Fledge/practice`. Deleting sessions never
  touches practice folders or any other workspace; they are your files.
- **An exported report**: delete the file, and ask anyone you sent it to to delete their copy.

Deleting a session or everything also clears the data from the database file itself: freed space
is overwritten, the file is rewritten, and its write-ahead log is emptied. Deleting or editing a
note does the same for the note's old text: it is overwritten in the database and the write-ahead
log is emptied straight away. To remove every trace of Fledge's own data at once, stop Fledge
(Ctrl+C in its window) and delete the `~/.fledge` folder.
