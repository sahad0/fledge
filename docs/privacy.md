# Privacy and data

Fledge runs on your machine. There is no Fledge account and no telemetry. Nothing leaves your
machine unless you export a report, or you join a live interview with a code and agree to share
(see [Live interview rooms](#live-interview-rooms)). This page lists exactly what is recorded, where
it is kept, what can leave your machine and how to delete it.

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
| Room events | Only in a live interview room (see [Live interview rooms](#live-interview-rooms)): what you consented to, who joined or left, questions, snippets and timer changes from the interviewer, when you paused sharing, which files an interviewer viewed, and when the room ended |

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

**When a change is recorded, and with which time.** Fledge records a file change you make by hand
close to when it happens:

- right after each command you run in a Fledge shell tab finishes, before the command itself;
- within about three seconds for a change from anywhere else (your own editor, a script, a git
  client). Fledge watches the workspace folder for changes while the session records, and looks
  only at the files that changed. Where the system offers no folder watching, it looks at the
  whole workspace every 15 seconds instead;
- when the agent finishes a turn, and when the session ends, as before.

The time on such an event is when Fledge noticed the change, not the file's modification time.
Fledge cannot know exactly when you saved, and a modification time is easy to set to anything; the
moment Fledge noticed is what it actually knows, and it keeps the log in the order things were
seen. A burst of saves within a second or so is recorded as one change. Editors' scratch files
(swap files such as `.swp`, backups ending in `~`, lock files such as `.#name`) are never recorded.
While an agent's tool is changing a file, Fledge leaves that file to the agent's own report, and
while an agent's shell command runs it waits, so the agent's changes are not recorded as yours.
Commits are recorded the same way: after every command (yours or the agent's) Fledge checks
whether git's HEAD moved, and it notices a commit made from outside Fledge within a few seconds.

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
| Event log, sessions, workspace copies, notes; for an interview, the witness's receipts and certificate and the rooms service's public keys | `~/.fledge/fledge.sqlite` (plus `fledge.sqlite-wal` and `fledge.sqlite-shm` beside it) |
| Claude Code hook settings and shell hook files for each session | `~/.fledge/sessions/<session id>/` |
| Practice workspaces | `~/Fledge/practice/<task>-<time>/` |
| Interview workspaces | `~/Fledge/practice/interview-<company>-<time>/` |
| Exported report files | Wherever you save them |

On Windows `~` is your user folder, such as `C:\Users\<you>`. Set `FLEDGE_HOME` to move the first
two, and `FLEDGE_PRACTICE_DIR` to move practice workspaces. Your own workspace folders stay where
they are; Fledge only writes to them when you save in its editor.

## What leaves your machine

Fledge sends nothing on its own. Its server listens on `127.0.0.1` only, so other computers on your
network cannot reach it, and it refuses browser requests from other websites. The only time Fledge
itself contacts another computer is a live interview you join (below).

Two other things can leave your machine:

- **Your agent tools.** Claude Code and any other agent you run talk to their own providers under
  your own account and their own terms. Fledge does not change what they send.
- **Report files you export.** An exported file contains the whole session: the workspace folder's
  name (not its full path), the task, every event listed above (prompts, agent replies, tool
  output, diffs, command output), the report and your notes. It does not contain the workspace
  copies. In a session recorded before path replacement was added, the events still hold the full
  paths, which often include your user name. Read the file before you send it; it is plain JSON.

A printed report holds the same report you see, without the app's top bar and editing controls.

## Live interview rooms

A company can run a live interview through a rooms service. You join with a code they give you.
Fledge has no rooms service set by default: it contacts one only when you start a join, and only
the one named in that join or in `FLEDGE_ROOM_SERVICE`. The full protocol is in
[room-protocol.md](room-protocol.md).

**When you join.** Fledge sends the rooms service the code, the name you typed, and Fledge's name
and version. It also downloads the service's public witness keys. The service answers with the
company's name. Nothing from any of your sessions is sent.

**While you wait, and while the consent request is on screen.** Nothing from your sessions is
sent. The service knows you are connected. If you decline or leave, nothing more is sent, ever.

**What you are asked to agree to.** The consent request lists the company, what the rooms service
says it checked about who the company is (that the company controls a domain, that its operator
checked the company by hand, or that nobody checked), the rooms service,
everyone in the room by name and role, whether interviewers may open files in your workspace, how
many days the company keeps what you share, the task and the rules for agents. Fledge shows all of
it. It refuses a request it would have to change to record, or one that names a different service
or interview. What the service says about the company is that service's statement, not Fledge's:
Fledge does not check companies, and for a service whose keys are not built into Fledge it says
so. The statement is recorded in your log with the rest of the request.

**After you consent.** Fledge makes a new folder for the interview, starts a new session there and
shares only that session. Your other sessions are never sent. These go to the rooms service, which
relays them to the people in the room you were shown. Someone who joins later gets nothing until
Fledge has recorded their arrival in your log and listed them for you. What is sent:

- Every event of the interview session, as it is recorded: the same events listed at the top of
  this page, as they are stored (secrets redacted, your folder paths replaced, each text cut at
  16 KB). That includes your prompts, the agent's replies and tool output, diffs, and what
  commands printed.
- Files from the interview folder that an interviewer asks for, one at a time, and only if the
  consent said files are shared: only files git would track, never files with secret-looking
  names, nothing over 1 MB, no binary files, and secrets redacted by the same patterns. Every
  request, whatever the answer, is recorded in your log.
- That you paused or resumed, that you saw who joined or left, and the end.

Never sent: other sessions, the terminal screen or raw terminal output, keystrokes, your screen,
your clipboard, files outside the interview folder, or anything while you have not consented. No
message from the room can run a command, change a file or read outside the interview folder. A
snippet an interviewer sends is shown for you to copy; Fledge never applies it.

**Pause.** While sharing is paused, Fledge sends only each event's number and hash. Interviewers
learn that you paused and since when, how many events you recorded since, and when the latest one
was. They see no content and cannot open files. Pause is not off the record: everything recorded
while paused is sent in full when you resume, or when the interview ends, and it is in your report.

**At the end.** When the interviewer ends the interview, or you leave, or you end the session,
Fledge records the end, sends the rest of the log and asks for a certificate.

**What the rooms service keeps.** The service receives everything above, and its operator can see
it. It signs a receipt for each event and a certificate at the end, and Fledge keeps those with
your session. The company keeps what you shared for the number of days the consent named. The
rooms service built with Fledge deletes the shared events, the consent, the certificate, names and
notes when that time is up, and keeps the receipts (hashes, numbers, times and the session id),
the certificate's hash, and the interview's own settings. Interviewer notes stay with the service
and never reach your machine. Deleting your session in Fledge does not delete the company's copy;
ask them.

**On your machine.** The receipts, the certificate and the service's public keys are kept in
`fledge.sqlite` with the session. The room token that lets Fledge reconnect is kept in memory only
and is gone when Fledge stops.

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
who controls that machine could produce a log of work they did not do. That is why a report is
labelled self-recorded. A session from a live interview can be labelled witnessed: a rooms service
received each event as it was recorded and signed for it. That shows when each event existed and
that none changed since, not that the work was done as shown. If this copy of Fledge does not have
the service's keys built in, the label says the log was signed by a service it does not know.

## Deleting data

- **A note**: delete it from the report.
- **One session**: once it has ended, delete it from the session list or its report. This removes
  its events, notes, workspace hashes, an interview's receipts and certificate, and its files
  under `~/.fledge/sessions`. A session that is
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
