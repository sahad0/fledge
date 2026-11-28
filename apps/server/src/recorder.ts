import { resolve } from "node:path";

import {
  diffTexts,
  eventInput,
  isSecretPath,
  type ChangeActor,
  type ChangesResponse,
  type DiffResult,
  type EventInput,
  type FileChange,
  type FledgeEvent,
  type WriteFileResponse,
} from "@fledge/core";
import { ApprovalTracker, ClaudeHookPayload, planClaudeHook } from "./claude.ts";
import { sessionEnded } from "./errors.ts";
import { commitInfo, commitsSince, headSha } from "./git.ts";
import type { Snapshot, SnapshotEntry, Store } from "./store.ts";
import {
  decodeText,
  readEntry,
  resolveInside,
  scanWorkspace,
  secretLines,
  secretText,
  writeWorkspaceFile,
} from "./workspace.ts";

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
      return events;
    });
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

  async #reconcile(sessionId: string, paths?: ReadonlyArray<string>): Promise<FledgeEvent[]> {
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
    const candidates = paths ?? [...new Set([...last.keys(), ...current.keys()])].sort();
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

    const claimKeys: string[] = [];
    let head: string | null | undefined;
    if (paths === undefined) {
      head = await headSha(root);
      const previous = this.#store.headSha(sessionId);
      if (head !== null && head !== previous) {
        for (const sha of await commitsSince(root, previous, head)) {
          if (this.#store.hasCommit(sessionId, sha)) continue;
          const info = await commitInfo(root, sha);
          claimKeys.push(this.#store.commitKey(sessionId, sha));
          inputs.push(
            eventInput("git.commit", {
              session: sessionId,
              ts: new Date().toISOString(),
              source: "recorder",
              provider: null,
              data: { sha, message: info.message, filesChanged: info.filesChanged, origin: "detected" },
            }),
          );
        }
      }
    }

    const events = inputs.length > 0 ? this.#store.append(sessionId, inputs, claimKeys) : [];
    if (paths === undefined) {
      this.#store.replaceSnapshot(sessionId, "last", current);
      this.#shellTouched.delete(sessionId);
      if (head !== undefined) this.#store.setHeadSha(sessionId, head);
    } else {
      for (const path of paths) {
        this.#store.setSnapshotEntry(sessionId, "last", path, current.get(path) ?? null);
        shellTouched.delete(path);
      }
    }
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

  /** Runs the final ground-truth pass, then closes the session. */
  /** Appends a shell tab's command events, in turn with other work; nothing once the session ended. */
  recordCommand(sessionId: string, inputs: ReadonlyArray<EventInput>, claimKeys: ReadonlyArray<string>): Promise<FledgeEvent[]> {
    return this.#serial(sessionId, async () => {
      const session = this.#store.getSession(sessionId);
      if (session === null || session.status === "ended") return [];
      return this.#store.append(sessionId, inputs, claimKeys);
    });
  }

  /** Runs the final ground-truth pass, closes the session and drops its copies of workspace files. */
  async endSession(sessionId: string, reason: string) {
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
