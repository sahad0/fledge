# Fledge

Fledge is an open-source app for showing how you work with AI coding agents on a real coding
task. You work in your own agent tools inside Fledge; it records what happened into a
tamper-evident log on your machine and turns it into a report you can share.

It is built for developers to get hired the proper way: judged on how they actually work with
the tools they would use on the job, in a way that is fair to the developer and useful to the
company.

## Who it is for

- **Developers** who want to practise agentic coding on realistic tasks and see an honest
  account of how they did, or who are asked to do a take-home or live exercise with it.
- **Interviewers and hiring teams** who want to see the process behind a solution, not just the
  final diff, and talk it through with the candidate.

## What a session looks like

1. Pick a practice task, or open a folder that has a `fledge.task.json` in it (any git repository).
2. Read the task and open an agent terminal (Claude Code) or a shell beside the editor.
3. Work as you normally would: prompt the agent, review its changes, edit by hand, run the tests.
4. End the session. Fledge runs a last check of the files and closes the log.
5. Read the report: skill scores with the evidence behind each one, key moments you can click
   through, and the full timeline. Add your own notes, then print it or export it if someone
   asked for it.

## Quick start

Requirements:

- Node.js 24.2 or later, and pnpm
- Git
- An agent CLI you install and sign in to yourself, such as Claude Code. Fledge never handles
  your agent account or keys.

```sh
pnpm install
pnpm start
```

`pnpm start` builds the interface the first time, starts Fledge on `http://127.0.0.1:4317` (or
the next free port) and opens it in an app window or your browser. `pnpm start -- --no-open`
skips opening it; `--port <n>` picks another first port. Press Ctrl+C to stop.

## What is recorded, and what is never collected

Fledge records the session's prompts, the agent's tool calls and replies, file edits by the agent
and by you, commands run by the agent or typed in Fledge's shell tabs, test runs and commits.
Obvious secrets are stripped, files with secret-looking names (such as `.env`) never have their
content kept, and your folder paths are replaced with `<workspace>` and `~`. Everything stays in
`~/.fledge` on your machine; Fledge itself sends nothing anywhere. You can delete one ended
session or everything from the app.

It never uses your webcam or microphone, never logs keystrokes and never captures your screen.
Details, file locations and how to delete data: [docs/privacy.md](docs/privacy.md).

## Running an interview with it

The free version has no shared rooms. For a live interview the candidate shares the Fledge window
in an ordinary video call. Afterwards they export a report file, and the interviewer opens it in
their own copy of Fledge, which re-checks the log and recomputes the scores. See
[docs/interviews.md](docs/interviews.md), including the advice on fairness.

A paid version for companies, with live shared rooms, company-sponsored agent access and hosted
workspaces, is planned. It does not exist yet, and the free version will stay free and local.

## How scoring works

Six skills, each from a formula you can read, with fixed weights. A session with too little
evidence gets no overall score. The numbers are a starting guess, not calibrated against hiring
outcomes, and are meant to guide a conversation, not decide one. Every formula is in
[docs/scoring.md](docs/scoring.md).

## Practice tasks

`examples/tasks` holds small, dependency-free Node projects: a feature, a bug fix in a messy
codebase, a review of a change an agent already made, and a broken build to debug. They appear in
the app's practice list. To write your own, see [docs/tasks.md](docs/tasks.md).

## Current limits

- **Claude Code is the only agent whose actions are recorded.** Codex CLI and Gemini CLI can run
  in a Fledge terminal, but only their effects (file changes and commits) are seen, not their
  prompts or tool calls.
- **Shell recording covers PowerShell, bash and zsh.** Commands typed in Fledge's shell tabs are
  recorded through a prompt hook, tested automatically with Windows PowerShell, PowerShell 7,
  bash and zsh. Any other shell (fish, cmd, nushell) opens unrecorded and says so in its tab, and
  then only file changes and commits are seen there. Set `FLEDGE_SHELL` to choose the shell.
  Terminals outside Fledge are never recorded.
- **Scoring is uncalibrated.** The weights and thresholds are starting guesses. Code quality is not
  scored at all yet.
- **Self-recorded sessions can be faked.** The log is hash-chained, so editing it afterwards is
  detectable (a report whose log fails the check shows no score), but someone who controls their
  own machine can produce a log of work they did not do the way it looks. Reports say
  "self-recorded" for this reason. Treat a report as the start of
  a conversation.
- **Used by hand on Windows 11 only.** The automated tests, including terminals and shell
  recording, pass on Windows, macOS and Linux, but nobody has yet run a whole session with a live
  agent on macOS or Linux. Reports of what breaks there are welcome.
- Early software: expect rough edges and changes to the report format.

## Learn more

- [PRINCIPLES.md](PRINCIPLES.md): the commitments Fledge is built on
- [docs/scoring.md](docs/scoring.md), [docs/privacy.md](docs/privacy.md),
  [docs/interviews.md](docs/interviews.md), [docs/tasks.md](docs/tasks.md)
- [docs/api.md](docs/api.md): the local HTTP, WebSocket and MCP API
- [CONTRIBUTING.md](CONTRIBUTING.md)

## Licence

Apache-2.0. See [LICENSE](LICENSE). Copyright Fledge contributors.
