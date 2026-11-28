# Fledge

Fledge is an open-source desktop app for assessing agentic coding. A developer opens a coding
task in a workspace folder and works on it with the AI coding agents they like (Claude Code
first), launched in terminals inside the app, and can edit files by hand. Fledge records
everything into an append-only, hash-chained event log, scores the session and shows a report.
Reviewers' own agents can read sessions and reports over MCP. Everything stays on the machine.

**Status: early.** The local server and its API work; the interface is not built yet.

## Layout

- `packages/core` (`@fledge/core`): event schema, session, task and report types, API types,
  hygiene, detectors, diffs, analysis and scoring. `@fledge/core/node` adds hashing.
- `apps/server` (`@fledge/server`): the local server (HTTP, WebSockets, Claude Code hooks, MCP).
- `apps/web`: the interface (scaffold).
- `examples/tasks/cart-totals`: a small demo task.
- `docs/api.md`: the HTTP and WebSocket API.

## Run

Requires Node 26 and pnpm 12.

```sh
pnpm install
pnpm dev:server          # http://127.0.0.1:4317; prints a link with the UI token
pnpm dev:web             # http://localhost:5173, proxies to the server
pnpm demo:task ../demo   # a git repo with the demo task, to open as a session
pnpm test
pnpm typecheck
```

Data lives in `~/.fledge` (`FLEDGE_HOME`). The port is `FLEDGE_PORT` (default 4317).

## License

Apache-2.0. Copyright Fledge contributors.
