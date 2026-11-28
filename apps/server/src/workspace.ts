import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

import { createHmac, randomBytes } from "node:crypto";

import { isSecretPath, type FileTreeNode } from "@fledge/core";
import { sha256Hex } from "@fledge/core/node";

import { ApiError } from "./errors.ts";
import { listWorkspaceFiles } from "./git.ts";
import type { Snapshot, SnapshotEntry } from "./store.ts";

/** Files larger than this keep only a hash in snapshots and are not served to the editor. */
export const MAX_FILE_BYTES = 1024 * 1024;

const BLOCKED_SEGMENTS = new Set([".git"]);

/** Workspace-relative path with forward slashes, from an absolute or relative path. */
export function toWorkspacePath(root: string, path: string): string | null {
  const absolute = isAbsolute(path) ? resolve(path) : resolve(root, path);
  const rel = relative(resolve(root), absolute);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return null;
  return rel.split(sep).join("/");
}

/**
 * Resolves a caller-supplied workspace-relative path to an absolute one inside the workspace, or
 * throws `path_outside_workspace`. Rejects `..` escapes, absolute paths, `.git` and symlinks that
 * leave the workspace.
 */
export async function resolveInside(root: string, path: string): Promise<{ absolute: string; rel: string }> {
  const outside = () =>
    new ApiError(400, "path_outside_workspace", `Path ${JSON.stringify(path)} is outside the workspace.`);
  if (path.includes("\0") || isAbsolute(path) || /^[a-zA-Z]:/.test(path)) throw outside();
  const rel = toWorkspacePath(root, path);
  if (rel === null || rel.split("/").some((part) => BLOCKED_SEGMENTS.has(part))) throw outside();
  const absolute = resolve(root, rel);
  // A symlink inside the workspace may point outside it; check the deepest existing ancestor.
  const realRoot = await realpath(root);
  let probe = absolute;
  for (;;) {
    try {
      const real = await realpath(probe);
      const inside = relative(realRoot, real);
      if (inside.startsWith("..") || isAbsolute(inside)) throw outside();
      break;
    } catch (error) {
      if (error instanceof ApiError) throw error;
      const parent = dirname(probe);
      if (parent === probe) break;
      probe = parent;
    }
  }
  return { absolute, rel };
}

export function isBinary(content: Uint8Array): boolean {
  const end = Math.min(content.length, 8000);
  for (let index = 0; index < end; index += 1) if (content[index] === 0) return true;
  return false;
}

export function decodeText(content: Uint8Array | null): string | null {
  return content === null || isBinary(content) ? null : Buffer.from(content).toString("utf8");
}

// Secret files are kept as one keyed hash per line, never as content: enough to count changed
// lines, useless without the key, which lives only in this process. After a restart the old line
// hashes no longer match the key, and a change is recorded without line counts.
const LINE_KEY = randomBytes(32);
const SECRET_HEADER = `fledge-secret-lines ${sha256Hex(LINE_KEY).slice(0, 12)}\n`;

/** A secret file's content as keyed line hashes, with a header naming the key. */
export function secretLines(content: Uint8Array | string): string {
  const text = (typeof content === "string" ? content : Buffer.from(content).toString("utf8"))
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n");
  const lines = text.split("\n").map((line) => createHmac("sha256", LINE_KEY).update(line).digest("hex").slice(0, 16));
  return SECRET_HEADER + lines.join("\n");
}

/** The line hashes of a secret file's snapshot entry; null when made under another key. */
export function secretText(entry: SnapshotEntry): string | null {
  if (entry.content === null) return null;
  const text = Buffer.from(entry.content).toString("utf8");
  return text.startsWith(SECRET_HEADER) ? text.slice(SECRET_HEADER.length) : null;
}

/** `path` decides whether the file is a secret (only its name counts). */
export function snapshotEntry(content: Uint8Array, path: string): SnapshotEntry {
  if (isSecretPath(path)) {
    return {
      hash: sha256Hex(content),
      size: content.length,
      content: content.length <= MAX_FILE_BYTES ? Buffer.from(secretLines(content), "utf8") : null,
    };
  }
  return {
    hash: sha256Hex(content),
    size: content.length,
    content: content.length <= MAX_FILE_BYTES ? content : null,
  };
}

/** Reads one workspace file as a snapshot entry; null when it does not exist or is not a file. */
export async function readEntry(absolute: string): Promise<SnapshotEntry | null> {
  try {
    const stat = await lstat(absolute);
    if (!stat.isFile()) return null;
    return snapshotEntry(await readFile(absolute), absolute);
  } catch {
    return null;
  }
}

/** Every file git would track in the workspace, with its content hash. */
export async function scanWorkspace(root: string): Promise<Snapshot> {
  const snapshot: Snapshot = new Map();
  for (const path of await listWorkspaceFiles(root)) {
    const entry = await readEntry(resolve(root, path));
    if (entry !== null) snapshot.set(path, entry);
  }
  return snapshot;
}

export async function writeWorkspaceFile(absolute: string, content: string): Promise<void> {
  await mkdir(dirname(absolute), { recursive: true });
  await writeFile(absolute, content, "utf8");
}

export function buildTree(paths: Iterable<string>): FileTreeNode {
  interface Mutable {
    name: string;
    path: string;
    type: "file" | "dir";
    children?: Map<string, Mutable>;
  }
  const root: Mutable = { name: "", path: "", type: "dir", children: new Map() };
  for (const path of paths) {
    let node = root;
    const parts = path.split("/");
    parts.forEach((part, index) => {
      const isFile = index === parts.length - 1;
      let child = node.children!.get(part);
      if (child === undefined) {
        child = {
          name: part,
          path: parts.slice(0, index + 1).join("/"),
          type: isFile ? "file" : "dir",
          ...(isFile ? {} : { children: new Map() }),
        };
        node.children!.set(part, child);
      }
      node = child;
    });
  }
  const freeze = (node: Mutable): FileTreeNode => {
    if (node.type === "file") return { name: node.name, path: node.path, type: "file" };
    const children = [...node.children!.values()]
      .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === "dir" ? -1 : 1))
      .map(freeze);
    return { name: node.name, path: node.path, type: "dir", children };
  };
  return freeze(root);
}
