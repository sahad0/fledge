# Contributing

Thanks for helping. Fledge is small on purpose; the best contributions keep it that way. Read
[PRINCIPLES.md](PRINCIPLES.md) first: a change that breaks one of them will not be merged, however
good the code is.

## Set up

You need Node.js 24.2 or later, pnpm and Git. The full test suite runs on Node 24. Development
has been on Windows 11; macOS and Linux are untested, and fixes for them are welcome. Shell-tab
recording is tested live only with Windows PowerShell; for PowerShell 7, bash and zsh only the
generated setup text is unit-tested, and none has been tried in a real session.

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

## Run the tests

```sh
pnpm test                         # core and server (Vitest)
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
