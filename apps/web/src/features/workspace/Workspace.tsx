import { useEffect, useMemo, useRef, useState } from "react";
import type { FledgeEvent, SessionDetail } from "@fledge/core";
import { useNavigate } from "react-router";

import { useClient } from "../../api/context.tsx";
import { Button } from "../../components/ui/Button.tsx";
import { Dialog } from "../../components/ui/Dialog.tsx";
import { Splitter } from "../../components/ui/Splitter.tsx";
import { useAsync } from "../../hooks/useAsync.ts";
import { isNumber, usePersistentState } from "../../hooks/usePersistentState.ts";
import { useWindowWidth } from "../../hooks/useWindowWidth.ts";
import { roomNotices } from "../../lib/room.ts";
import { changeMarks } from "../../lib/tree.ts";
import { useRoom } from "../room/RoomContext.tsx";
import { LeaveDialog, PauseDialog, RoomBar, RoomNoticeStrip, RoomPanel } from "../room/RoomWorkspace.tsx";
import { AgentArea } from "./AgentArea.tsx";
import { EditorArea, ROOM_TAB, TASK_TAB } from "./EditorArea.tsx";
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
/** Below this editor width the Interview panel opens over the workspace instead of in a tab. */
const ROOM_TAB_MIN = 420;
const isStringList =(value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === "string");

/**
 * The live room this session records into, if any, with its notices and actions. Null for every
 * session that is not a room's.
 */
function useSessionRoom(sessionId: string) {
  const { view, act } = useRoom();
  const room = view !== null && view.session?.id === sessionId && view.phase !== "idle" ? view : null;
  const [seen, setSeen] = usePersistentState<string[]>(`fledge.room.seen.${sessionId}`, [], isStringList);
  const notices = useMemo(() => (room === null ? [] : roomNotices(room)), [room]);
  const unseen = notices.filter((notice) => !seen.includes(notice.key));
  const markSeen = () => setSeen(notices.map((notice) => notice.key));
  const [busy, setBusy] = useState<"pause" | "resume" | "leave" | null>(null);
  const [error, setError] = useState<unknown>(null);
  const run = async (name: "pause" | "resume" | "leave", call: Parameters<typeof act>[0]) => {
    setBusy(name);
    setError(null);
    try {
      await act(call);
      return true;
    } catch (caught) {
      setError(caught);
      return false;
    } finally {
      setBusy(null);
    }
  };
  return { room, notices, unseen, markSeen, busy, error, run, clearError: () => setError(null) };
}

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
  const windowWidth = useWindowWidth();
  const agentMax = Math.max(360, windowWidth - sidebarWidth - EDITOR_MIN);
  const room = useSessionRoom(session.id);
  const roomView = room.room;
  const sharing = roomView !== null && (roomView.phase === "live" || roomView.phase === "paused");
  const [roomDialog, setRoomDialog] = useState<"pause" | "leave" | null>(null);
  const roomRef = useRef(false);
  roomRef.current = roomView !== null && !(roomView.phase === "ended" && roomView.ended?.reason === "stopped");
  // When the editor column is too narrow to read in, the Interview panel opens over the workspace
  // instead of in a tab, so it is always reachable.
  const editorWidth = windowWidth - sidebarWidth - Math.min(agentWidth, agentMax) - 2;
  const roomAsDrawer = editorWidth < ROOM_TAB_MIN;
  const [drawerOpen, setDrawerOpen] = useState(false);
  const panelOpen = roomAsDrawer ? drawerOpen : active === ROOM_TAB;
  // Questions and snippets on the Interview tab count as seen while it is open.
  const unseenOnTab = room.unseen.filter((notice) => notice.kind === "question" || notice.kind === "snippet").length;
  useEffect(() => {
    if (panelOpen && room.unseen.length > 0) room.markSeen();
  });
  const roomPanel =
    roomView === null ? null : (
      <RoomPanel
        view={roomView}
        busy={room.busy === "resume"}
        error={roomDialog === null ? room.error : null}
        onPause={() => {
          room.clearError();
          setRoomDialog("pause");
        }}
        onResume={() => void room.run("resume", (client) => client.resumeRoom())}
      />
    );
  const openRoomTab = () => {
    if (roomAsDrawer) setDrawerOpen(true);
    else setActive(ROOM_TAB);
    room.markSeen();
  };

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
      // A room's session ends with the room: the interview page shows the certificate arriving.
      navigate(roomRef.current ? "/interview" : reportPath);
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
        onLeaveRoom={sharing ? () => setRoomDialog("leave") : undefined}
        roomTimer={sharing && roomView?.timer?.endsAt != null}
      />
      {roomView !== null && sharing && (
        <>
          <RoomBar
            view={roomView}
            busy={room.busy === "resume"}
            onPause={() => {
              room.clearError();
              setRoomDialog("pause");
            }}
            onResume={() => void room.run("resume", (client) => client.resumeRoom())}
            onOpenPanel={() => (roomAsDrawer && drawerOpen ? setDrawerOpen(false) : openRoomTab())}
          />
          {!panelOpen && <RoomNoticeStrip notices={room.unseen} onShow={openRoomTab} onDismiss={room.markSeen} />}
        </>
      )}
      {roomView !== null && roomView.phase === "ended" && roomView.ended?.reason === "stopped" && (
        <p role="status" className="no-print m-0 flex h-7 shrink-0 items-center border-b border-line bg-panel px-4 text-[12.5px] text-fg-2">
          <span className="truncate">{roomView.ended.message} Nothing more is shared. This session still records on this machine only.</span>
        </p>
      )}
      <main className="relative flex min-h-0 flex-1">
        {roomPanel !== null && roomAsDrawer && drawerOpen && (
          <aside aria-label="Interview" className="absolute inset-y-0 right-0 z-30 flex w-[min(560px,100%)] flex-col border-l border-line-2 bg-base">
            <div className="flex h-9 shrink-0 items-center justify-between border-b border-line bg-panel pr-2 pl-4">
              <h2 className="m-0 text-[13px] font-semibold">Interview</h2>
              <Button variant="ghost" onClick={() => setDrawerOpen(false)} className="h-6 px-2">
                Close
              </Button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">{roomPanel}</div>
          </aside>
        )}
        <Sidebar
          width={sidebarWidth}
          sessionId={session.id}
          task={session.task}
          tree={tree.state}
          marks={marks}
          changedCount={changes.state.data ? changedFiles.length : null}
          activePath={active === TASK_TAB || active === ROOM_TAB ? null : active}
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
          roomTab={roomPanel === null || roomAsDrawer ? undefined : { unread: unseenOnTab, content: roomPanel }}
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
      <StatusBar
        count={stream.count}
        lastTest={stream.lastTest}
        unsaved={unsaved}
        branch={session.branch}
        sharing={roomView === null || !sharing ? "local" : roomView.phase === "paused" ? "paused" : "live"}
      />
      <PauseDialog
        open={roomDialog === "pause"}
        busy={room.busy === "pause"}
        error={roomDialog === "pause" ? room.error : null}
        onClose={() => setRoomDialog(null)}
        onConfirm={async () => {
          if (await room.run("pause", (client) => client.pauseRoom())) setRoomDialog(null);
        }}
      />
      <LeaveDialog
        open={roomDialog === "leave"}
        busy={room.busy === "leave"}
        error={roomDialog === "leave" ? room.error : null}
        onClose={() => setRoomDialog(null)}
        onConfirm={async () => {
          if (await room.run("leave", (client) => client.leaveRoom(null))) navigate("/interview");
        }}
      />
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
