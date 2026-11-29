# Contributing

Thanks for helping. Fledge is small on purpose; the best contributions keep it that way. Read
[PRINCIPLES.md](PRINCIPLES.md) first: a change that breaks one of them will not be merged, however
good the code is.

## Set up

You need Node.js 24.2 or later, pnpm and Git. CI runs the full test suite on Node 24 on Linux and
Windows for every push, and on macOS for pull requests and when started by hand. Development has
been on Windows 11; on macOS and Linux only the automated tests have run, so fixes from real use
there are welcome.

The shell recording test starts a real tab for every hookable shell it finds on your machine
(Windows PowerShell, PowerShell 7, bash, zsh) and skips the ones you do not have. CI names the
shells each system must have in `FLEDGE_TEST_SHELLS`, so a missing one fails there.

```sh
pnpm install
pnpm start                # build the UI if needed, run Fledge and open it
```

For work on the interface, run the server and the Vite dev server side by side:

```sh
pnpm dev:server           # http://127.0.0.1:4317, prints a link with the UI token
pnpm dev:web              # http://localhost:5173, proxies to the server
pnpm demo:task ../demo    # a git repository with a practice task, to open as a session
```

Set `FLEDGE_HOME` to a scratch folder while developing, so test sessions do not mix with your
own. Do not run the server under `node --watch`; closing a terminal would crash it.

## The desktop app

`apps/desktop` wraps the same server and UI in an Electron window. Electron's main process
starts the server from `apps/server` and shows the UI through the usual one-use launch link.
There is no second copy of the server's logic: change the server, not the desktop app.

```sh
pnpm desktop:dev          # build what is stale, then run the app from the repository
pnpm desktop:dist         # build the installer for this system into apps/desktop/dist/release
```

The first `pnpm desktop:dev` downloads Electron (about 100 MB). `pnpm install` skips that
download on purpose, so CI and contributors who never run the app do not pay for it. Set
`FLEDGE_HOME` (and `FLEDGE_PRACTICE_DIR`) to scratch folders here too: with `FLEDGE_HOME` set,
the app also keeps its window size and browser profile there, so a test run never touches your
installed copy. Ctrl+C in the terminal, or closing the window, shuts the app down cleanly.

To drive the app from a script (Playwright, or the DevTools protocol), start it with
`--remote-debugging-port=<port>`. `pnpm desktop:dev` always accepts it. A packaged build ignores
it, and `--remote-debugging-pipe`, because any program on the computer could then control the
window. For an automated test of a packaged build, set `FLEDGE_DESKTOP_ALLOW_REMOTE_DEBUGGING=1`
in that run's environment only:

```powershell
$env:FLEDGE_HOME = "$env:TEMP\fledge-test"; $env:FLEDGE_DESKTOP_ALLOW_REMOTE_DEBUGGING = "1"
& apps\desktop\dist\release\win-unpacked\Fledge.exe --remote-debugging-port=9333
```

The window has no permissions except writing to the clipboard from Fledge's own pages, which the
copy buttons need. Reading the clipboard, notifications, camera, microphone and the rest are
denied.

`pnpm desktop:dist` bundles the main process and the whole server into one JavaScript file with
esbuild, so the app never runs TypeScript. `node-pty` is the one native module; it is copied in
next to the bundle and kept outside `app.asar`. On Windows this builds an NSIS installer that
installs for the current user only. macOS (`.dmg`) and Linux (AppImage) builds run in the
**Desktop** workflow, which you start by hand from the Actions tab. Nothing is signed or
published. To change the app icon, edit the mark in `apps/desktop/scripts/icons.ts` and run
`pnpm --filter @fledge/desktop icons`.

## Run the tests

```sh
pnpm test                         # core, server and desktop app (Vitest)
pnpm --filter @fledge/web test    # the web app
pnpm typecheck
```

Each practice task has its own tests, which fail on purpose until the task is solved. Check a
task with `npm test` inside its folder; see [docs/tasks.md](docs/tasks.md).

## Where things live

| Path | What |
| --- | --- |
| `packages/core` | Event schema (`events.ts`), task file (`task.ts`), secret stripping (`hygiene.ts`), path replacement and secret file names (`paths.ts`), test and commit detection (`detectors.ts`), scoring (`analysis/`), report and API types. No Node-only code except `node.ts`. |
| `apps/server` | The local server: HTTP and WebSocket API, recording (`recorder.ts`, `claude.ts`, and `shellIntegration.ts` for shell tabs), terminals, the event store, MCP, practice tasks and report files. |
| `apps/web` | The interface (React and Vite). `src/mock` runs it without a server. |
| `apps/desktop` | The Electron desktop app and its installer build. |
| `scripts` | `start.ts` (`pnpm start`) and the demo workspace script. |
| `examples/tasks` | Practice tasks. |
| `design/v2` | The visual design and its rules. |
| `docs` | User and contributor documentation; `docs/api.md` describes the API. |

## Adding support for another agent

Each recorded agent has one adapter file in `apps/server/src` that turns what the agent reports
(for Claude Code, its hook calls) into Fledge events, and nothing else. `claude.ts` is the
example to follow. A new adapter comes with fixture tests: real payloads captured from the agent,
kept in a fixtures file like `test/claudeFixtures.ts`, and tests like `claude.test.ts` that check
the events produced from them. Then register the tool in `tools.ts`. Do not change the event
schema for one agent; if an agent needs something new, open an issue first.

## Changing scoring

Every number is in `packages/core/src/analysis/calibration.ts`. A change to a formula or a
number needs a test, a bump of the scoring version and an update to
[docs/scoring.md](docs/scoring.md) in the same change. Explain in the pull request what sessions
it makes fairer.

## Commits and pull requests

Commit messages follow the style in `git log`: a conventional type, an optional scope and a
plain sentence in the present tense.

```
feat(web): rebuild the app in the v2 design
design: add the v2 direction (Workbench workspace, Dossier report)
docs: explain the minimum evidence rule
```

Keep one change per pull request. Say what problem it solves, how you tested it, and include
before and after screenshots for interface changes. Contributions are under the Apache-2.0
licence.

## Privacy and security

Never add telemetry, network calls or recording of anything outside the session (see
[docs/privacy.md](docs/privacy.md)). If you find a security problem, do not describe it in a
public issue; open an issue asking for a private contact instead.
