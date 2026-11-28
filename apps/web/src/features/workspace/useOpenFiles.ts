import { useCallback, useRef, useState } from "react";

import { useClient } from "../../api/context.tsx";
import { errorMessage } from "../../api/errors.ts";

export interface OpenFile {
  readonly path: string;
  readonly status: "loading" | "ready" | "error";
  /** What the editor shows. */
  readonly content: string;
  /** What is on disk as far as we know; `content !== saved` means unsaved edits. */
  readonly saved: string;
  readonly error: string | null;
  readonly saving: boolean;
  readonly saveError: string | null;
  /** Someone else changed the file on disk while it had unsaved edits here. */
  readonly diskChanged: boolean;
}

export const isDirty = (file: OpenFile) => file.status === "ready" && file.content !== file.saved;

/** Open editor tabs: loading, editing, saving, and following changes made on disk. */
export function useOpenFiles(sessionId: string) {
  const client = useClient();
  const [files, setFiles] = useState<ReadonlyArray<OpenFile>>([]);
  const filesRef = useRef(files);
  filesRef.current = files;

  const patch = useCallback((path: string, update: (file: OpenFile) => OpenFile) => {
    setFiles((current) => current.map((file) => (file.path === path ? update(file) : file)));
  }, []);

  const fetchContent = useCallback(
    async (path: string): Promise<{ text: string } | { error: string }> => {
      try {
        const response = await client.readFile(sessionId, path);
        if (response.binary || response.content === null) return { error: "This is a binary file, so it cannot be shown here." };
        return { text: response.content };
      } catch (error) {
        return { error: errorMessage(error) };
      }
    },
    [client, sessionId],
  );

  const open = useCallback(
    (path: string) => {
      if (filesRef.current.some((file) => file.path === path)) return;
      const fresh: OpenFile = { path, status: "loading", content: "", saved: "", error: null, saving: false, saveError: null, diskChanged: false };
      setFiles((current) => [...current, fresh]);
      void fetchContent(path).then((result) =>
        patch(path, (file) =>
          "text" in result
            ? { ...file, status: "ready", content: result.text, saved: result.text }
            : { ...file, status: "error", error: result.error },
        ),
      );
    },
    [fetchContent, patch],
  );

  const close = useCallback((path: string) => {
    setFiles((current) => current.filter((file) => file.path !== path));
  }, []);

  const change = useCallback((path: string, content: string) => patch(path, (file) => ({ ...file, content })), [patch]);

  const save = useCallback(
    async (path: string) => {
      const file = filesRef.current.find((candidate) => candidate.path === path);
      if (file === undefined || file.status !== "ready" || file.saving) return;
      const content = file.content;
      patch(path, (current) => ({ ...current, saving: true, saveError: null }));
      try {
        await client.writeFile(sessionId, { path, content });
        patch(path, (current) => ({ ...current, saving: false, saved: content, diskChanged: false }));
      } catch (error) {
        patch(path, (current) => ({ ...current, saving: false, saveError: errorMessage(error) }));
      }
    },
    [client, patch, sessionId],
  );

  /** Re-reads the file from disk, dropping unsaved edits. */
  const reload = useCallback(
    async (path: string) => {
      const result = await fetchContent(path);
      patch(path, (file) =>
        "text" in result
          ? { ...file, status: "ready", content: result.text, saved: result.text, diskChanged: false, error: null }
          : { ...file, status: "error", error: result.error },
      );
    },
    [fetchContent, patch],
  );

  /** A file.edit event touched `path`: follow it, unless that would throw away unsaved work. */
  const onDiskEdit = useCallback(
    async (path: string) => {
      const before = filesRef.current.find((file) => file.path === path);
      if (before === undefined || before.status === "loading") return;
      const result = await fetchContent(path);
      if (!("text" in result)) return;
      patch(path, (file) => {
        if (result.text === file.saved) return file; // our own save coming back
        if (file.status === "ready" && file.content !== file.saved) return { ...file, diskChanged: true };
        return { ...file, status: "ready", content: result.text, saved: result.text, error: null };
      });
    },
    [fetchContent, patch],
  );

  const keepMine = useCallback((path: string) => patch(path, (file) => ({ ...file, diskChanged: false })), [patch]);

  return { files, open, close, change, save, reload, onDiskEdit, keepMine };
}
