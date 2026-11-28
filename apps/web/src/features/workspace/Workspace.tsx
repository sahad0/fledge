import { useEffect, useMemo, useRef, useState } from "react";
import type { FledgeEvent, SessionDetail } from "@fledge/core";
import { useNavigate } from "react-router";

import { useClient } from "../../api/context.tsx";
import { Button } from "../../components/ui/Button.tsx";
import { Dialog } from "../../components/ui/Dialog.tsx";
import { useAsync } from "../../hooks/useAsync.ts";
import { changeTags } from "../../lib/tree.ts";
import { CHANGES_TAB, EditorCard } from "./EditorCard.tsx";
import { FilesCard } from "./FilesCard.tsx";
import { FinishDialog } from "./FinishDialog.tsx";
import { TaskCard } from "./TaskCard.tsx";
import { TerminalPanel } from "./TerminalPanel.tsx";
import type { TestState } from "./TestResultPanel.tsx";
import { isDirty, useOpenFiles } from "./useOpenFiles.ts";
import { useSessionEvents } from "./useSessionEvents.ts";
import { WorkspaceBar } from "./WorkspaceBar.tsx";

/** Events that can change files on disk, so the tree and the Changes tab refresh after them. */
const CHANGING: ReadonlySet<FledgeEvent["type"]> = new Set(["file.edit", "command.run", "tool.result", "git.commit"]);

export function Workspace({ session }: { session: SessionDetail }) {
  const client = useClient();
  const navigate = useNavigate();
  const reportPath = `/sessions/${encodeURIComponent(session.id)}/report`;

  const tree = useAsync(() => client.getFileTree(session.id), [client, session.id]);
  const changes = useAsync(() => client.getChanges(session.id), [client, session.id]);
  const openFiles = useOpenFiles(session.id);
  const [active, setActive] = useState<string>(CHANGES_TAB);
  const [tests, setTests] = useState<TestState>({ kind: "idle" });
  const [finishing, setFinishing] = useState(false);
  const [confirmClose, setConfirmClose] = useState<string | null>(null);

  // Bursts of agent edits arrive close together; refresh once they settle.
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(refreshTimer.current), []);
  const scheduleRefresh = () => {
    clearTimeout(refreshTimer.current);
    refreshTimer.current = setTimeout(() => {
      tree.reload({ quiet: true });
      changes.reload({ quiet: true });
    }, 400);
  };

  const stream = useSessionEvents(session, (event, live) => {
    if (!live) return;
    if (event.type === "session.end") {
      navigate(reportPath);
      return;
    }
    if (CHANGING.has(event.type)) scheduleRefresh();
    if (event.type === "file.edit" && typeof event.data.path === "string") {
      void openFiles.onDiskEdit(event.data.path.replaceAll("\\", "/"));
    }
  });

  const tags = useMemo(() => changeTags(changes.state.data?.files ?? []), [changes.state.data]);

  const openFile = (path: string) => {
    openFiles.open(path);
    setActive(path);
  };

  const requestCloseFile = (path: string) => {
    const file = openFiles.files.find((candidate) => candidate.path === path);
    if (file && isDirty(file)) setConfirmClose(path);
    else closeFile(path);
  };

  const closeFile = (path: string) => {
    setConfirmClose(null);
    const index = openFiles.files.findIndex((candidate) => candidate.path === path);
    openFiles.close(path);
    if (active === path) {
      const remaining = openFiles.files.filter((candidate) => candidate.path !== path);
      setActive(remaining[Math.min(index, remaining.length - 1)]?.path ?? CHANGES_TAB);
    }
  };

  const runTests = async () => {
    setTests({ kind: "running" });
    try {
      setTests({ kind: "done", result: await client.runTests(session.id) });
    } catch (error) {
      setTests({ kind: "error", error });
    }
  };

  // Ctrl+S saves the open file anywhere in the workspace except inside a terminal, where the
  // keystroke belongs to the program running there.
  const saveActive = useRef(() => {});
  saveActive.current = () => {
    const file = openFiles.files.find((candidate) => candidate.path === active);
    if (file && isDirty(file)) void openFiles.save(file.path);
  };
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "s" || event.shiftKey || event.altKey) return;
      if (event.target instanceof Element && event.target.closest(".fl-terminal")) return;
      event.preventDefault();
      saveActive.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const unsaved = openFiles.files.filter(isDirty).length;
  useEffect(() => {
    if (unsaved === 0) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [unsaved]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <WorkspaceBar
        session={session}
        eventCount={stream.count}
        streamStatus={stream.status}
        tests={tests}
        onRunTests={() => void runTests()}
        onCloseTests={() => setTests({ kind: "idle" })}
        onFinish={() => setFinishing(true)}
      />
      <main className="grid min-h-0 flex-1 grid-cols-[clamp(240px,20vw,300px)_minmax(0,1fr)_clamp(340px,30vw,460px)] grid-rows-[minmax(0,1fr)] gap-3 p-3">
        <div className="flex min-h-0 flex-col gap-3">
          <TaskCard sessionId={session.id} task={session.task} />
          <FilesCard
            tree={tree.state}
            onReload={() => tree.reload({ quiet: true })}
            tags={tags}
            activePath={active === CHANGES_TAB ? null : active}
            onOpen={openFile}
          />
        </div>
        <EditorCard
          openFiles={openFiles}
          active={active}
          onActivate={setActive}
          onCloseFile={requestCloseFile}
          changes={changes.state}
          onReloadChanges={() => changes.reload()}
          onOpenFile={openFile}
          edits={stream.edits}
          provider={session.provider}
        />
        <TerminalPanel sessionId={session.id} />
      </main>
      <footer className="flex h-[34px] shrink-0 items-center gap-2 border-t border-line bg-surface px-[18px] text-[12.5px] text-muted">
        <span className="size-2 rounded-full bg-accent" aria-hidden="true" />
        Prompts, agent actions, edits, commands and tests in this workspace are recorded. Nothing leaves this computer.
      </footer>
      <Dialog
        open={confirmClose !== null}
        onClose={() => setConfirmClose(null)}
        title="Close without saving?"
        actions={
          <>
            <Button onClick={() => setConfirmClose(null)}>Keep it open</Button>
            <Button variant="danger" onClick={() => confirmClose !== null && closeFile(confirmClose)}>
              Close and discard edits
            </Button>
          </>
        }
      >
        <span className="font-mono">{confirmClose}</span> has edits that are not saved. Closing the tab throws them away.
      </Dialog>
      <FinishDialog
        open={finishing}
        unsaved={unsaved}
        onClose={() => setFinishing(false)}
        onConfirm={async () => {
          await client.endSession(session.id);
          navigate(reportPath);
        }}
      />
    </div>
  );
}
