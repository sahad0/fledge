import { existsSync, watch, type FSWatcher } from "node:fs";
import { stat } from "node:fs/promises";
import { resolve } from "node:path";

import {
  diffTexts,
  eventInput,
  runsGitCommit,
  isSecretPath,
  type ChangeActor,
  type ChangesResponse,
  type DiffResult,
  type EventInput,
  type FileChange,
  type FledgeEvent,
  type WriteFileResponse,
} from "@fledge/core";
import { ApprovalTracker, ClaudeHookPayload, EDIT_TOOLS, planClaudeHook, SHELL_TOOLS } from "./claude.ts";
import { sessionEnded } from "./errors.ts";
import { commitInfo, commitsSince, git, headSha } from "./git.ts";
import type { Snapshot, SnapshotEntry, Store } from "./store.ts";
import {
  decodeText,
  readEntry,
  resolveInside,
  scanWorkspace,
  secretLines,
  secretText,
  toWorkspacePath,
  writeWorkspaceFile,
} from "./workspace.ts";

/** After the last change in a burst, wait this long before looking, so a save is looked at once. */
export const NOTICE_QUIET_MS = 800;
/** ...but never longer than this after the first change of a burst. */
export const NOTICE_MAX_MS = 2_500;
/** Without a working file watcher, look at the whole workspace this often. */
const POLL_MS = 15_000;
/** An agent tool Fledge saw start but never saw end (a denied permission fires no hook) stops counting after this. */
const AGENT_TOOL_STALE_MS = 10 * 60 * 1000;

/** Editors' own scratch files: swap files, backups, lock files. Never recorded as anyone's edit. */
export const isEditorScratch = (path: string): boolean => {
  const name = path.split("/").pop() ?? "";
  return /~$/.test(name) || /\.sw[a-p]$/.test(name) || name.startsWith(".#") || /^#.*#$/.test(name) || name.startsWith(".~lock.");
};

interface Watch {
  readonly root: string;
  watcher: FSWatcher | null;
  poll: NodeJS.Timeout | null;
  /** Workspace-relative paths changed since the last look. */
  readonly dirty: Set<string>;
  /** Something changed that needs a look at the whole workspace (a folder, an unnamed change). */
  full: boolean;
  /** HEAD or a branch may have moved. */
  head: boolean;
  timer: NodeJS.Timeout | null;
  firstAt: number;
}

/** Who made the commits a HEAD check finds, when Fledge knows: a command that ran `git commit`. */
export interface CommitAttribution {
  readonly origin: "user" | "agent";
  readonly source: "user" | "agent";
  readonly provider: string | null;
  readonly terminalId: string | null;
  readonly ts: string;
}

interface AgentTool {
  /** The file an edit tool is changing; null for a shell tool, which may change any file. */
  readonly path: string | null;
  readonly at: number;
}

/** Text as an editor sees it, so CRLF or a BOM alone never reads as somebody's change. */
const normalizeText = (text: string) => text.replace(/^﻿/, "").replace(/\r\n/g, "\n");

/**
 * Line diff between two snapshot entries; null fields for binary or oversized content. A secret
 * file gets line counts from its line hashes and never a diff.
 */
function entryDiff(path: string, before: SnapshotEntry | null, after: SnapshotEntry | null): DiffResult {
  if (isSecretPath(path)) {
    const a = before === null ? null : secretText(before);
    const b = after === null ? null : secretText(after);
    if ((before !== null && a === null) || (after !== null && b === null)) {
      return { diff: null, additions: null, deletions: null };
    }
    return { ...diffTexts(path, a, b), diff: null };
  }
  const beforeText = before === null ? null : decodeText(before.content);
  const afterText = after === null ? null : decodeText(after.content);
  if ((before !== null && beforeText === null) || (after !== null && afterText === null)) {
    return { diff: null, additions: null, deletions: null };
  }
  return diffTexts(path, beforeText, afterText);
}

/**
 * Turns what happens in a workspace into events: Claude Code hooks, edits made through the Files
 * API, and the ground truth from git and the file system. Work for one session runs one at a time,
 * so snapshot updates never interleave.
 */
export class Recorder {
  readonly #store: Store;
  readonly #approvals = new ApprovalTracker();
  readonly #queues = new Map<string, Promise<unknown>>();
  /** Files the agent changed through a shell command since the last snapshot: path -> item id. */
  readonly #shellTouched = new Map<string, Map<string, string | null>>();
  /** Agent tools running now, per session: tool_use_id -> what it may be changing. */
  readonly #agentTools = new Map<string, Map<string, AgentTool>>();
  /** File watchers of recording sessions. */
  readonly #watches = new Map<string, Watch>();

  constructor(store: Store) {
    this.#store = store;
  }

  /** Runs `work` after every earlier piece of work for the same session has finished. */
  #serial<T>(sessionId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.#queues.get(sessionId) ?? Promise.resolve();
    const next = previous.then(work, work);
    const settled = next.catch(() => undefined);
    this.#queues.set(sessionId, settled);
    void settled.then(() => {
      if (this.#queues.get(sessionId) === settled) this.#queues.delete(sessionId);
    });
    return next;
  }

  /** Records the workspace as it is at session start, as both the start and the last snapshot. */
  async snapshotStart(sessionId: string, workspaceRoot: string): Promise<void> {
    const snapshot = await scanWorkspace(workspaceRoot);
    this.#store.replaceSnapshot(sessionId, "start", snapshot);
    this.#store.replaceSnapshot(sessionId, "last", snapshot);
  }

  /**
   * Applies one Claude Code hook call. Unknown hook events and closed sessions record nothing.
   * `terminalId` names the Fledge terminal the hook came from, when known.
   */
  handleClaudeHook(sessionId: string, rawPayload: unknown, terminalId: string | null = null): Promise<FledgeEvent[]> {
    const parsed = ClaudeHookPayload.safeParse(rawPayload);
    if (!parsed.success) return Promise.resolve([]);
    const payload = parsed.data;
    // Before anything waits: the agent's tool runs only after this hook is answered, so a file it
    // is about to change is known to be the agent's before the change can be noticed.
    this.#trackAgentTool(sessionId, payload);
    return this.#serial(sessionId, async () => {
      const session = this.#store.getSession(sessionId);
      if (session === null || session.status === "ended") return [];
      const plan = planClaudeHook(payload, {
        sessionId,
        workspaceRoot: session.workspaceRoot,
        ts: new Date().toISOString(),
        approvals: this.#approvals,
        terminalId,
      });
      if (plan === null || this.#store.isRecorded(plan.key)) return [];

      // The tool reported the file as it found it. If that differs from what Fledge last
      // accounted for, someone changed the file in between: record that first, as a human edit.
      const before: EventInput[] = [];
      for (const touch of plan.touches) {
        if (touch.via !== "edit" || touch.before === undefined) continue;
        const known = this.#store.getSnapshotEntry(sessionId, "last", touch.path);
        if (known !== null && known.content === null) continue;
        if (isSecretPath(touch.path)) {
          // Compare line hashes; the content is never kept, so the human edit gets counts only.
          const knownLines = known === null ? null : secretText(known);
          if (known !== null && knownLines === null) continue;
          const beforeLines = touch.before === null ? null : secretLines(touch.before).split("\n").slice(1).join("\n");
          if (knownLines === beforeLines) continue;
          const counts = diffTexts(touch.path, knownLines, beforeLines);
          before.push(this.#humanEdit(sessionId, touch.path, { ...counts, diff: null }, null));
          continue;
        }
        const knownText = known === null ? null : decodeText(known.content);
        if (known !== null && knownText === null) continue;
        const same =
          (knownText === null && touch.before === null) ||
          (knownText !== null && touch.before !== null && normalizeText(knownText) === normalizeText(touch.before));
        if (same) continue;
        const diff = diffTexts(touch.path, knownText, touch.before);
        before.push(this.#humanEdit(sessionId, touch.path, diff, null));
      }

      const commitKeys = plan.events
        .filter((event) => event.type === "git.commit" && typeof event.data.sha === "string")
        .map((event) => this.#store.commitKey(sessionId, event.data.sha as string));
      const events = this.#store.appendOnce(sessionId, plan.key, [...before, ...plan.events], commitKeys);
      if (events === null) return [];

      for (const touch of plan.touches) {
        if (touch.via === "edit") {
          const entry = await readEntry(resolve(session.workspaceRoot, touch.path));
          this.#store.setSnapshotEntry(sessionId, "last", touch.path, entry);
          this.#shellTouched.get(sessionId)?.delete(touch.path);
        } else {
          const touched = this.#shellTouched.get(sessionId) ?? new Map<string, string | null>();
          touched.set(touch.path, touch.itemId);
          this.#shellTouched.set(sessionId, touched);
        }
      }
      if (plan.reconcile) events.push(...(await this.#reconcile(sessionId)));
      // An agent's shell command may have committed, or changed files nothing reported: look now,
      // not at the end of the turn, unless another agent shell command is still running.
      const post = payload.hook_event_name === "PostToolUse" || payload.hook_event_name === "PostToolUseFailure";
      if (post && SHELL_TOOLS.has(payload.tool_name ?? "") && !this.#agentShellBusy(sessionId)) {
        const line = (payload.tool_input as { command?: unknown } | undefined)?.command;
        const agentCommitted = typeof line === "string" && runsGitCommit(line);
        events.push(
          ...(await this.#headCheck(
            sessionId,
            agentCommitted ? { origin: "agent", source: "agent", provider: "claude", terminalId, ts: new Date().toISOString() } : null,
          )),
        );
      }
      if (post) this.#scheduleLook(sessionId, 0);
      return events;
    });
  }

  #trackAgentTool(sessionId: string, payload: ClaudeHookPayload): void {
    const tools = this.#agentTools.get(sessionId) ?? new Map<string, AgentTool>();
    this.#agentTools.set(sessionId, tools);
    const tool = payload.tool_name ?? "";
    const id = payload.tool_use_id ?? `${tool}:untracked`;
    switch (payload.hook_event_name) {
      case "PreToolUse": {
        if (SHELL_TOOLS.has(tool)) tools.set(id, { path: null, at: Date.now() });
        else if (EDIT_TOOLS.has(tool)) {
          const input = (payload.tool_input ?? {}) as Record<string, unknown>;
          const raw = [input.file_path, input.notebook_path].find((value): value is string => typeof value === "string");
          const root = this.#store.getSession(sessionId)?.workspaceRoot;
          // An edit of a file Fledge cannot place could be anywhere: treat it like a shell command.
          const path = raw === undefined || root === undefined ? null : toWorkspacePath(root, raw);
          tools.set(id, { path, at: Date.now() });
        }
        break;
      }
      case "PostToolUse":
      case "PostToolUseFailure":
        tools.delete(id);
        break;
      case "Stop":
        tools.clear();
        break;
      default:
        break;
    }
  }

  #liveAgentTools(sessionId: string): AgentTool[] {
    const tools = this.#agentTools.get(sessionId);
    if (tools === undefined) return [];
    const now = Date.now();
    for (const [id, tool] of tools) if (now - tool.at > AGENT_TOOL_STALE_MS) tools.delete(id);
    return [...tools.values()];
  }

  /** An agent shell command (or an edit of a file Fledge cannot place) is running: any file may be the agent's. */
  #agentShellBusy(sessionId: string): boolean {
    return this.#liveAgentTools(sessionId).some((tool) => tool.path === null);
  }

  /** Files an agent edit tool is changing right now. */
  #agentEditPaths(sessionId: string): Set<string> {
    return new Set(this.#liveAgentTools(sessionId).flatMap((tool) => (tool.path === null ? [] : [tool.path])));
  }

  // Watching ---------------------------------------------------------------------------------

  /**
   * Watches a recording session's workspace, so a change made outside Fledge's own tools (an
   * editor, a script, a git client) is recorded within a few seconds of happening. Without a
   * working watcher, looks at the whole workspace every 15 seconds instead.
   */
  watch(sessionId: string, root: string): void {
    if (this.#watches.has(sessionId)) return;
    const entry: Watch = { root, watcher: null, poll: null, dirty: new Set(), full: false, head: false, timer: null, firstAt: 0 };
    this.#watches.set(sessionId, entry);
    const fallBack = () => {
      entry.watcher?.close();
      entry.watcher = null;
      if (entry.poll === null && this.#watches.get(sessionId) === entry) {
        entry.poll = setInterval(() => {
          entry.full = true;
          this.#scheduleLook(sessionId, 0);
        }, POLL_MS);
        entry.poll.unref();
      }
    };
    try {
      entry.watcher = watch(root, { recursive: true, persistent: false }, (_type, name) => this.#changed(sessionId, entry, name));
      entry.watcher.on("error", fallBack);
    } catch {
      fallBack();
    }
  }

  unwatch(sessionId: string): void {
    const entry = this.#watches.get(sessionId);
    if (entry === undefined) return;
    this.#watches.delete(sessionId);
    entry.watcher?.close();
    if (entry.poll !== null) clearInterval(entry.poll);
    if (entry.timer !== null) clearTimeout(entry.timer);
    this.#agentTools.delete(sessionId);
  }

  close(): void {
    for (const sessionId of [...this.#watches.keys()]) this.unwatch(sessionId);
  }

  #changed(sessionId: string, entry: Watch, name: string | Buffer | null): void {
    if (this.#watches.get(sessionId) !== entry) return;
    const rel = name === null ? null : String(name).replaceAll("\\", "/").replace(/^\.\//, "");
    if (rel === null || rel === "") entry.full = true;
    else {
      const parts = rel.split("/");
      if (parts.includes("node_modules")) return;
      if (parts[0] === ".git") {
        // A commit, checkout or reset moves HEAD or a branch; nothing else in .git matters here.
        if (/^\.git\/(?:HEAD|ORIG_HEAD|packed-refs|refs\/|logs\/HEAD)/.test(rel) && !rel.endsWith(".lock")) entry.head = true;
        else return;
      } else if (parts.includes(".git")) return;
      else entry.dirty.add(rel);
    }
    this.#scheduleLook(sessionId, null);
  }

  /** Looks at what changed after a quiet moment (null) or after `delayMs`. */
  #scheduleLook(sessionId: string, delayMs: number | null): void {
    const entry = this.#watches.get(sessionId);
    if (entry === undefined) return;
    const now = Date.now();
    if (entry.timer === null) entry.firstAt = now;
    else clearTimeout(entry.timer);
    const wait = delayMs ?? Math.max(0, Math.min(NOTICE_QUIET_MS, entry.firstAt + NOTICE_MAX_MS - now));
    entry.timer = setTimeout(() => {
      entry.timer = null;
      void this.#serial(sessionId, () => this.#look(sessionId, entry)).catch((error) => {
        // After the session stopped being watched (deleted, the server closing) a late look may fail; that is fine.
        if (this.#watches.get(sessionId) === entry) console.error(error);
      });
    }, wait);
    entry.timer.unref();
  }

  /** Records what changed since the last look. Waits while an agent shell command runs. */
  async #look(sessionId: string, entry: Watch): Promise<FledgeEvent[]> {
    if (this.#watches.get(sessionId) !== entry) return [];
    const session = this.#store.getSession(sessionId);
    if (session === null || session.status === "ended") {
      this.unwatch(sessionId);
      return [];
    }
    if (entry.dirty.size === 0 && !entry.full && !entry.head) return [];
    // A workspace that is gone (moved, a drive unplugged) is not a workspace whose files were all deleted.
    if (!existsSync(entry.root)) return [];
    // The agent may be changing any file: its PostToolUse looks again when it is done.
    if (this.#agentShellBusy(sessionId)) return [];
    const dirty = [...entry.dirty];
    const { full, head } = entry;
    entry.dirty.clear();
    entry.full = false;
    entry.head = false;
    const busy = this.#agentEditPaths(sessionId);
    // A file an agent edit is changing stays dirty; the agent's own report accounts for it.
    for (const path of busy) if (dirty.includes(path)) entry.dirty.add(path);
    let wholeWorkspace = full;
    const paths: string[] = [];
    for (const path of dirty) {
      if (busy.has(path)) continue;
      const info = await stat(resolve(entry.root, path)).catch(() => null);
      if (info?.isDirectory()) wholeWorkspace = true;
      else paths.push(path);
    }
    if (wholeWorkspace) return this.#reconcile(sessionId, undefined, { skip: busy });
    const trackable = paths.length > 0 ? await this.#trackable(sessionId, entry.root, paths) : [];
    const events = trackable.length > 0 ? await this.#reconcile(sessionId, trackable, { skip: busy }) : [];
    if (head) events.push(...(await this.#headCheck(sessionId)));
    return events;
  }

  /** Of these changed paths, the ones git would track now or that Fledge already holds a copy of. */
  async #trackable(sessionId: string, root: string, paths: ReadonlyArray<string>): Promise<string[]> {
    const last = this.#store.getSnapshot(sessionId, "last");
    const known = paths.filter((path) => last.has(path));
    const listed = new Set<string>();
    for (let index = 0; index < paths.length; index += 200) {
      const result = await git(root, ["--literal-pathspecs", "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...paths.slice(index, index + 200)]);
      for (const path of result.stdout.split("\0")) if (path.length > 0) listed.add(path);
    }
    return [...new Set([...known, ...paths.filter((path) => listed.has(path))])].filter(
      (path) => !path.split("/").some((part) => part === ".git" || part === "node_modules"),
    );
  }

  #humanEdit(sessionId: string, path: string, diff: DiffResult, itemId: string | null): EventInput {
    return eventInput("file.edit", {
      session: sessionId,
      ts: new Date().toISOString(),
      source: "user",
      provider: null,
      data: { itemId, path, additions: diff.additions, deletions: diff.deletions, diff: diff.diff, actor: "human" },
    });
  }

  /**
   * Ground truth: diffs the workspace against the last snapshot and logs what the hooks did not.
   * A changed file no agent edit accounted for becomes a human `file.edit`, unless a shell command
   * of the agent reported changing it. A moved HEAD becomes `git.commit` (origin `detected`) for
   * each commit the log does not already hold. `paths` limits the file check to those paths and
   * skips the HEAD check.
   */
  reconcile(sessionId: string, paths?: ReadonlyArray<string>): Promise<FledgeEvent[]> {
    return this.#serial(sessionId, () => this.#reconcile(sessionId, paths));
  }

  /**
   * `skip`: paths an agent tool is changing right now; neither diffed nor copied, so its own
   * report accounts for them. `head: false` leaves HEAD alone (a full pass checks it by default).
   */
  async #reconcile(
    sessionId: string,
    paths?: ReadonlyArray<string>,
    options: { readonly skip?: ReadonlySet<string>; readonly head?: boolean } = {},
  ): Promise<FledgeEvent[]> {
    const skip = options.skip ?? new Set<string>();
    const session = this.#store.requireSession(sessionId);
    if (session.status === "ended") return [];
    const root = session.workspaceRoot;
    const last = this.#store.getSnapshot(sessionId, "last");
    let current: Snapshot;
    if (paths === undefined) {
      current = await scanWorkspace(root);
    } else {
      current = new Map();
      for (const path of paths) {
        const entry = await readEntry(resolve(root, path));
        if (entry !== null) current.set(path, entry);
      }
    }
    const candidates = (paths ?? [...new Set([...last.keys(), ...current.keys()])].sort()).filter(
      (path) => !skip.has(path) && !isEditorScratch(path),
    );
    const shellTouched = this.#shellTouched.get(sessionId) ?? new Map<string, string | null>();

    const inputs: EventInput[] = [];
    for (const path of candidates) {
      const before = last.get(path) ?? null;
      const after = current.get(path) ?? null;
      if (before?.hash === after?.hash) continue;
      if (before !== null && after !== null && before.content !== null && after.content !== null) {
        const a = decodeText(before.content);
        const b = decodeText(after.content);
        if (a !== null && b !== null && normalizeText(a) === normalizeText(b)) continue;
      }
      const diff = entryDiff(path, before, after);
      if (shellTouched.has(path)) {
        inputs.push(
          eventInput("file.edit", {
            session: sessionId,
            ts: new Date().toISOString(),
            source: "agent",
            provider: "claude",
            data: {
              itemId: shellTouched.get(path) ?? null,
              path,
              additions: diff.additions,
              deletions: diff.deletions,
              diff: diff.diff,
              actor: "agent",
            },
          }),
        );
      } else {
        inputs.push(this.#humanEdit(sessionId, path, diff, null));
      }
    }

    const events = inputs.length > 0 ? this.#store.append(sessionId, inputs) : [];
    if (paths === undefined) {
      // Paths an agent tool is changing keep the copy Fledge had; the agent's report updates it.
      for (const path of skip) {
        const kept = last.get(path);
        if (kept === undefined) current.delete(path);
        else current.set(path, kept);
      }
      this.#store.replaceSnapshot(sessionId, "last", current);
      for (const path of [...shellTouched.keys()]) if (!skip.has(path)) shellTouched.delete(path);
    } else {
      for (const path of paths) {
        if (skip.has(path)) continue;
        this.#store.setSnapshotEntry(sessionId, "last", path, current.get(path) ?? null);
        shellTouched.delete(path);
      }
    }
    if (paths === undefined && options.head !== false) events.push(...(await this.#headCheck(sessionId)));
    return events;
  }

  /**
   * A moved HEAD becomes `git.commit` for each commit the log does not already hold, however it
   * was made: amend, rebase, a git client, a commit whose output was not captured. Origin
   * `detected`, unless `by` says the command that just finished ran `git commit` itself.
   */
  async #headCheck(sessionId: string, by: CommitAttribution | null = null): Promise<FledgeEvent[]> {
    const session = this.#store.getSession(sessionId);
    if (session === null || session.status === "ended") return [];
    const root = session.workspaceRoot;
    const head = await headSha(root);
    const previous = this.#store.headSha(sessionId);
    if (head === null || head === previous) return [];
    const inputs: EventInput[] = [];
    const claimKeys: string[] = [];
    for (const sha of await commitsSince(root, previous, head)) {
      if (this.#store.hasCommit(sessionId, sha)) continue;
      const info = await commitInfo(root, sha);
      claimKeys.push(this.#store.commitKey(sessionId, sha));
      inputs.push(
        eventInput("git.commit", {
          session: sessionId,
          ts: by?.ts ?? new Date().toISOString(),
          source: by?.source ?? "recorder",
          provider: by?.provider ?? null,
          data: {
            sha,
            message: info.message,
            filesChanged: info.filesChanged,
            origin: by?.origin ?? "detected",
            ...(by?.terminalId === undefined || by.terminalId === null ? {} : { terminalId: by.terminalId }),
          },
        }),
      );
    }
    const events = inputs.length > 0 ? this.#store.append(sessionId, inputs, claimKeys) : [];
    this.#store.setHeadSha(sessionId, head);
    return events;
  }

  /** Writes a file for the built-in editor and records it as a human edit. */
  writeFile(sessionId: string, path: string, content: string): Promise<WriteFileResponse> {
    return this.#serial(sessionId, async () => {
      const session = this.#store.requireSession(sessionId);
      if (session.status === "ended") throw sessionEnded(sessionId);
      const { absolute, rel } = await resolveInside(session.workspaceRoot, path);
      // Account for any change to this file nobody logged yet, so it is not folded into this one.
      await this.#reconcile(sessionId, [rel]);
      const before = await readEntry(absolute);
      await writeWorkspaceFile(absolute, content);
      const after = await readEntry(absolute);
      this.#store.setSnapshotEntry(sessionId, "last", rel, after);
      if (before !== null && after !== null && before.hash === after.hash) {
        return { path: rel, created: false, additions: 0, deletions: 0, seq: null };
      }
      const diff = entryDiff(rel, before, after);
      const [event] = this.#store.append(sessionId, [this.#humanEdit(sessionId, rel, diff, null)]);
      return {
        path: rel,
        created: before === null,
        additions: diff.additions,
        deletions: diff.deletions,
        seq: event?.seq ?? null,
      };
    });
  }

  /**
   * Appends a shell tab's command events, in turn with other work; nothing once the session
   * ended. `commits`: who made commits HEAD gained while the command ran, when its line ran
   * `git commit`.
   */
  recordCommand(
    sessionId: string,
    build: () => { inputs: ReadonlyArray<EventInput>; claimKeys: ReadonlyArray<string> },
    commits: CommitAttribution | null = null,
  ): Promise<FledgeEvent[]> {
    return this.#serial(sessionId, async () => {
      const session = this.#store.getSession(sessionId);
      if (session === null || session.status === "ended") return [];
      // Files the command changed are recorded before the command itself, as the candidate's
      // edits (a shell tab is theirs), unless an agent shell command is running at the same time.
      const agentShell = this.#agentShellBusy(sessionId);
      const edits = agentShell ? [] : await this.#reconcile(sessionId, undefined, { skip: this.#agentEditPaths(sessionId), head: false });
      // Built only now, so commits the command made are checked against the log as it is.
      const { inputs, claimKeys } = build();
      const events = this.#store.append(sessionId, inputs, claimKeys);
      // Then HEAD, for a commit the command made that its output did not show.
      const made = agentShell ? [] : await this.#headCheck(sessionId, commits);
      if (agentShell) this.#scheduleLook(sessionId, null);
      return [...edits, ...events, ...made];
    });
  }

  /** Runs the final ground-truth pass, closes the session and drops its copies of workspace files. */
  async endSession(sessionId: string, reason: string) {
    this.unwatch(sessionId);
    await this.reconcile(sessionId);
    this.#approvals.forget(sessionId);
    return this.#serial(sessionId, async () => {
      const ended = this.#store.endSession(sessionId, reason);
      // Nothing diffs against them once the log is closed; the hashes stay for `changes`.
      this.#store.dropSnapshotContent(sessionId);
      this.#shellTouched.delete(sessionId);
      return ended;
    });
  }

  /** The workspace now versus the session start, with who the log says changed each file. */
  async changes(sessionId: string): Promise<ChangesResponse> {
    const session = this.#store.requireSession(sessionId);
    const start = this.#store.getSnapshot(sessionId, "start");
    const current = await scanWorkspace(session.workspaceRoot);

    const history = new Map<string, { actors: Set<ChangeActor>; last: ChangeActor; at: string }>();
    for (const event of this.#store.allEvents(sessionId)) {
      if (event.type !== "file.edit") continue;
      const path = typeof event.data.path === "string" ? event.data.path : null;
      const actor: ChangeActor = event.data.actor === "human" ? "human" : "agent";
      if (path === null) continue;
      const entry = history.get(path) ?? { actors: new Set<ChangeActor>(), last: actor, at: event.ts };
      entry.actors.add(actor);
      entry.last = actor;
      entry.at = event.ts;
      history.set(path, entry);
    }

    const files: FileChange[] = [];
    for (const path of [...new Set([...start.keys(), ...current.keys()])].sort()) {
      const before = start.get(path) ?? null;
      const after = current.get(path) ?? null;
      if (before?.hash === after?.hash) continue;
      const diff = entryDiff(path, before, after);
      const binary =
        (before !== null && before.content !== null && decodeText(before.content) === null) ||
        (after !== null && after.content !== null && decodeText(after.content) === null);
      const known = history.get(path);
      files.push({
        path,
        status: before === null ? "added" : after === null ? "deleted" : "modified",
        additions: diff.additions,
        deletions: diff.deletions,
        diff: diff.diff,
        binary,
        changedBy: known === undefined ? [] : [...known.actors].sort(),
        lastChangedBy: known?.last ?? null,
        lastChangedAt: known?.at ?? null,
      });
    }
    return { files };
  }
}
