import { useEffect, useMemo, useRef, useState } from "react";
import type { FledgeEvent, SessionDetail } from "@fledge/core";
import { useNavigate } from "react-router";

import { useClient } from "../../api/context.tsx";
import { Button } from "../../components/ui/Button.tsx";
import { Dialog } from "../../components/ui/Dialog.tsx";
import { Splitter } from "../../components/ui/Splitter.tsx";
import { useAsync } from "../../hooks/useAsync.ts";
import { isNumber, usePersistentState } from "../../hooks/usePersistentState.ts";
import { changeMarks } from "../../lib/tree.ts";
import { AgentArea } from "./AgentArea.tsx";
import { EditorArea, TASK_TAB } from "./EditorArea.tsx";
import { FinishDialog } from "./FinishDialog.tsx";
import { Sidebar } from "./Sidebar.tsx";
import { StatusBar } from "./StatusBar.tsx";
import { TestResultPanel, type TestState } from "./TestResultPanel.tsx";
import { isDirty, useOpenFiles } from "./useOpenFiles.ts";
import { useSessionEvents } from "./useSessionEvents.ts";
import { WorkspaceBar } from "./WorkspaceBar.tsx";

/** Events that can change files on disk, so the tree and the change marks refresh after them. */
const CHANGING: ReadonlySet<FledgeEvent["type"]> = new Set(["file.edit", "command.run", "tool.result", "git.commit"]);

const SIDEBAR = { initial: 240, min: 180, max: 420 };
const EDITOR_MIN = 320;
const agentDefault = () => Math.min(720, Math.max(360, Math.round(window.innerWidth * 0.4)));

export function Workspace({ session }: { session: SessionDetail }) {
  const client = useClient();
  const navigate = useNavigate();
  const reportPath = `/sessions/${encodeURIComponent(session.id)}/report`;

  const tree = useAsync(() => client.getFileTree(session.id), [client, session.id]);
  const changes = useAsync(() => client.getChanges(session.id), [client, session.id]);
  const openFiles = useOpenFiles(session.id);
  const [active, setActive] = useState<string>(TASK_TAB);
  const [tests, setTests] = useState<TestState>({ kind: "idle" });
  const [finishing, setFinishing] = useState(false);
  const [confirmClose, setConfirmClose] = useState<string | null>(null);
  const [sidebarWidth, setSidebarWidth] = usePersistentState("fledge.pane.sidebar", SIDEBAR.initial, isNumber);
  const [agentWidth, setAgentWidth] = usePersistentState("fledge.pane.agent", agentDefault(), isNumber);
  const agentMax = Math.max(360, window.innerWidth - sidebarWidth - EDITOR_MIN);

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

  const changedFiles = useMemo(() => changes.state.data?.files ?? [], [changes.state.data]);
  const marks = useMemo(() => changeMarks(changedFiles), [changedFiles]);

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
      setActive(remaining[Math.min(index, remaining.length - 1)]?.path ?? TASK_TAB);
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
        brandWidth={sidebarWidth + 1}
        streamStatus={stream.status}
        testsRunning={tests.kind === "running"}
        onRunTests={() => void runTests()}
        onFinish={() => setFinishing(true)}
      />
      <main className="flex min-h-0 flex-1">
        <Sidebar
          width={sidebarWidth}
          sessionId={session.id}
          task={session.task}
          tree={tree.state}
          marks={marks}
          changedCount={changes.state.data ? changedFiles.length : null}
          activePath={active === TASK_TAB ? null : active}
          onOpen={openFile}
          onReloadTree={() => tree.reload()}
        />
        <Splitter
          direction="x"
          label="Resize the sidebar"
          value={sidebarWidth}
          min={SIDEBAR.min}
          max={SIDEBAR.max}
          onChange={setSidebarWidth}
          onReset={() => setSidebarWidth(SIDEBAR.initial)}
        />
        <EditorArea
          openFiles={openFiles}
          active={active}
          onActivate={setActive}
          onCloseFile={requestCloseFile}
          changes={changedFiles}
          task={session.task}
          title={session.title}
        />
        <Splitter
          direction="x"
          label="Resize the agent area"
          value={Math.min(agentWidth, agentMax)}
          min={320}
          max={agentMax}
          invert
          onChange={setAgentWidth}
          onReset={() => setAgentWidth(agentDefault())}
        />
        <AgentArea sessionId={session.id} width={Math.min(agentWidth, agentMax)} events={stream.recent} eventCount={stream.count} />
      </main>
      <TestResultPanel state={tests} command={session.task?.testCommand ?? null} onClose={() => setTests({ kind: "idle" })} />
      <StatusBar count={stream.count} lastTest={stream.lastTest} unsaved={unsaved} branch={session.branch} />
      <Dialog
        open={confirmClose !== null}
        onClose={() => setConfirmClose(null)}
        title="Close without saving?"
        actions={
          <>
            <Button onClick={() => setConfirmClose(null)}>Keep it open</Button>
            <Button variant="danger" onClick={() => confirmClose !== null && closeFile(confirmClose)}>
              Close and discard
            </Button>
          </>
        }
      >
        <span className="font-mono">{confirmClose}</span> has unsaved edits. Closing the tab throws them away.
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
