// Workspace files an interviewer may see (docs/room-protocol.md 9.2): only files git would track,
// never secret-named ones, at most 1 MiB, text only, and content through the same secret
// redaction as event text. Each answer is decided here; the engine records it before sending.
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";

import { isSecretPath, redactSecrets, ROOM_LIMITS, utf8Length, WorkspacePath } from "@fledge/core";

import { ApiError } from "../errors.ts";
import { listWorkspaceFiles } from "../git.ts";
import { isBinary, resolveInside } from "../workspace.ts";

export type FileReadStatus = "ok" | "not_found" | "not_shared" | "secret" | "too_large" | "binary" | "paused" | "disabled";

export interface FileListAnswer {
  readonly status: "ok";
  readonly entries: Array<{ path: string; size: number }>;
  readonly truncated: boolean;
}

export interface FileReadAnswer {
  readonly status: FileReadStatus;
  readonly size: number | null;
  readonly content: string | null;
}

/** Room for the envelope and the other fields of a file result inside the 4 MiB frame. */
const FRAME_SLACK = 4096;

/** Tracked files minus secret-named ones, as git lists them, with their sizes. */
async function sharedFiles(root: string): Promise<string[]> {
  return (await listWorkspaceFiles(root)).filter((path) => !isSecretPath(path) && WorkspacePath.safeParse(path).success);
}

export async function listSharedFiles(root: string): Promise<FileListAnswer> {
  const entries: Array<{ path: string; size: number }> = [];
  let truncated = false;
  let bytes = 0;
  for (const path of await sharedFiles(root)) {
    let size: number;
    try {
      const info = await stat(join(root, path));
      if (!info.isFile()) continue;
      size = info.size;
    } catch {
      continue; // tracked but deleted from disk: nothing to list
    }
    const entryBytes = utf8Length(JSON.stringify({ path, size })) + 1;
    if (entries.length >= ROOM_LIMITS.fileListEntries || bytes + entryBytes > ROOM_LIMITS.candidateMessageBytes - FRAME_SLACK) {
      truncated = true;
      break;
    }
    entries.push({ path, size });
    bytes += entryBytes;
  }
  return { status: "ok", entries, truncated };
}

export async function readSharedFile(root: string, path: string): Promise<FileReadAnswer> {
  if (!WorkspacePath.safeParse(path).success) return { status: "not_shared", size: null, content: null };
  if (isSecretPath(path)) return { status: "secret", size: null, content: null };
  let absolute: string;
  try {
    // Symlinks are followed: a link that leaves the workspace is not shared.
    ({ absolute } = await resolveInside(root, path));
  } catch (error) {
    if (error instanceof ApiError) return { status: "not_shared", size: null, content: null };
    throw error;
  }
  if (!(await sharedFiles(root)).includes(path)) return { status: "not_shared", size: null, content: null };
  let size: number;
  try {
    const info = await stat(absolute);
    if (!info.isFile()) return { status: "not_found", size: null, content: null };
    size = info.size;
  } catch {
    return { status: "not_found", size: null, content: null };
  }
  if (size > ROOM_LIMITS.fileBytes) return { status: "too_large", size, content: null };
  const bytes = await readFile(absolute);
  if (isBinary(bytes)) return { status: "binary", size, content: null };
  // Invalid UTF-8 becomes U+FFFD. Redacted like event text; not cut, hashed or witnessed.
  const content = redactSecrets(Buffer.from(bytes).toString("utf8"));
  if (utf8Length(JSON.stringify(content)) > ROOM_LIMITS.candidateMessageBytes - FRAME_SLACK) {
    return { status: "too_large", size, content: null };
  }
  return { status: "ok", size, content };
}
