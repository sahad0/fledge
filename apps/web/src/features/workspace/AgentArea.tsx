import { useRef, useState, type ReactNode } from "react";
import type { FledgeEvent, TerminalInfo, TerminalKind, ToolInfo, ToolsResponse } from "@fledge/core";
import { Plus } from "lucide-react";

import { useClient } from "../../api/context.tsx";
import { errorMessage } from "../../api/errors.ts";
import { Button } from "../../components/ui/Button.tsx";
import { Dialog } from "../../components/ui/Dialog.tsx";
import { Splitter } from "../../components/ui/Splitter.tsx";
import { InlineError } from "../../components/ui/States.tsx";
import { panelId, tabId, Tabs } from "../../components/ui/Tabs.tsx";
import { Tooltip } from "../../components/ui/Tooltip.tsx";
import { useAsync } from "../../hooks/useAsync.ts";
import { isNumber, usePersistentState } from "../../hooks/usePersistentState.ts";
import { AGENT_STATE_LABELS, agentState, type AgentState } from "../../lib/agentState.ts";
import { InstallPopover } from "./InstallPopover.tsx";
import { SessionFeed } from "./SessionFeed.tsx";
import { TerminalView } from "./TerminalView.tsx";

const PREFIX = "term";
const FEED_DEFAULT = 152;
const isBoolean = (value: unknown): value is boolean => typeof value === "boolean";

/** Rough terminal size for a new pty, so the first screen is drawn at about the right width. */
function estimateSize(element: HTMLElement | null): { cols?: number; rows?: number } {
  if (element === null || element.offsetWidth === 0) return {};
  const cols = Math.floor((element.offsetWidth - 24) / 7.5);
  const rows = Math.floor((element.offsetHeight - 24) / 18.75);
  return cols >= 10 && rows >= 2 ? { cols: Math.min(cols, 1000), rows: Math.min(rows, 500) } : {};
}

function launchHint(tool: ToolInfo): string {
  const version = tool.version ? ` ${tool.version}.` : "";
  if (tool.kind === "shell") return `A plain terminal in the workspace.${version}`;
  if (!tool.recorded) return `Fledge records this terminal, but not ${tool.label}'s prompts and actions.${version}`;
  return `Its prompts, edits and commands are recorded.${version}`;
}

function StateBadge({ state, exited }: { state: AgentState | null; exited: boolean }): ReactNode {
  if (exited) return <span className="text-[12px] text-fg-3">exited</span>;
  if (state === "needs_answer")
    return (
      <span className="flex items-center gap-1.5 text-[12px] text-warn">
        <i aria-hidden="true" className="size-1.5 rounded-full bg-warn" />
        {AGENT_STATE_LABELS.needs_answer}
      </span>
    );
  if (state === null) return null;
  return <span className="text-[12px] text-fg-3">{AGENT_STATE_LABELS[state].toLowerCase()}</span>;
}

/** The right pane: launchers, a tab per terminal, the terminals, and the session feed under them. */
export function AgentArea({ sessionId, width, events, eventCount }: { sessionId: string; width: number; events: ReadonlyArray<FledgeEvent>; eventCount: number }) {
  const client = useClient();
  const tools = useAsync(() => client.getTools(), [client]);
  const [rechecked, setRechecked] = useState<ToolsResponse | null>(null);
  const [rechecking, setRechecking] = useState(false);
  const existing = useAsync(() => client.listTerminals(sessionId), [client, sessionId]);
  const [created, setCreated] = useState<ReadonlyArray<TerminalInfo>>([]);
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const [exited, setExited] = useState<ReadonlySet<string>>(new Set());
  const [active, setActive] = useState<string | null>(null);
  const [launching, setLaunching] = useState<TerminalKind | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<TerminalInfo | null>(null);
  const [closing, setClosing] = useState(false);
  const [feedHeight, setFeedHeight] = usePersistentState("fledge.pane.feed", FEED_DEFAULT, isNumber);
  const [feedOpen, setFeedOpen] = usePersistentState("fledge.pane.feedOpen", true, isBoolean);
  const area = useRef<HTMLDivElement>(null);

  // The server keeps exited terminals listed; after a reload only the running ones come back.
  const restored = (existing.state.data?.terminals ?? []).filter((terminal) => terminal.status === "running");
  const terminals = [...restored, ...created].filter(
    (terminal, index, all) => !closed.has(terminal.id) && all.findIndex((other) => other.id === terminal.id) === index,
  );
  const current = terminals.find((terminal) => terminal.id === active) ?? terminals[0] ?? null;
  const isRunning = (terminal: TerminalInfo) => terminal.status === "running" && !exited.has(terminal.id);

  const toolList = (rechecked ?? tools.state.data)?.tools ?? [];
  // Each tab folds the events tagged with its own terminal id. Tools Fledge does not record emit
  // no such events, so their tabs show no state rather than a misleading "idle".
  const recorded = new Set(toolList.filter((tool) => tool.recorded).map((tool) => tool.kind));
  const stateOf = (terminal: TerminalInfo): AgentState | null => (recorded.has(terminal.kind) ? agentState(events, terminal.id) : null);

  const checkAgain = async () => {
    setRechecking(true);
    try {
      setRechecked(await client.getTools({ refresh: true }));
    } catch {
      // The launcher keeps the last answer; the panel's "still not found" line covers it.
    } finally {
      setRechecking(false);
    }
  };

  const launch = async (kind: TerminalKind) => {
    setError(null);
    setLaunching(kind);
    try {
      const terminal = await client.createTerminal(sessionId, { kind, ...estimateSize(area.current) });
      setCreated((list) => [...list, terminal]);
      setActive(terminal.id);
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setLaunching(null);
    }
  };

  const remove = async (terminal: TerminalInfo) => {
    setClosing(true);
    try {
      await client.killTerminal(sessionId, terminal.id);
    } catch {
      // Already gone on the server; closing the tab is still right.
    }
    setClosing(false);
    setConfirming(null);
    setClosed((set) => new Set(set).add(terminal.id));
  };

  const requestClose = (terminal: TerminalInfo) => {
    if (isRunning(terminal)) setConfirming(terminal);
    else void remove(terminal);
  };

  const currentTool = toolList.find((tool) => tool.kind === current?.kind);

  return (
    <section aria-label="Agents" className="flex min-h-0 shrink-0 flex-col bg-base" style={{ width }}>
      <Tabs
        items={terminals.map((terminal) => ({
          id: terminal.id,
          name: terminal.title,
          label: terminal.title,
          badge: <StateBadge state={stateOf(terminal)} exited={!isRunning(terminal)} />,
          onClose: () => requestClose(terminal),
        }))}
        value={current?.id ?? null}
        onChange={setActive}
        label="Terminals"
        idPrefix={PREFIX}
      />
      <div className="flex h-7 shrink-0 items-center gap-1 border-b border-line pr-4 pl-2" role="group" aria-label="Open an agent or shell">
        {tools.state.status === "error" ? (
          <span className="px-2 text-fg-2">
            Could not check the installed tools.{" "}
            <button type="button" className="text-fg underline" onClick={() => tools.reload()}>
              Try again
            </button>
          </span>
        ) : tools.state.status === "loading" ? (
          <span role="status" className="px-2 text-fg-3">
            Checking tools…
          </span>
        ) : (
          toolList.map((tool, index) => {
            if (!tool.installed) return <InstallPopover key={tool.kind} tool={tool} checking={rechecking} onCheckAgain={() => void checkAgain()} />;
            const unavailable = launching !== null;
            return (
              <Tooltip key={tool.kind} content={launchHint(tool)} align={index === 0 ? "start" : "center"}>
                {(describedBy) => (
                  <button
                    type="button"
                    {...describedBy}
                    aria-disabled={unavailable}
                    onClick={() => {
                      if (!unavailable) void launch(tool.kind);
                    }}
                    className="flex h-6 items-center gap-1 rounded px-2 whitespace-nowrap text-fg-2 hover:bg-raised hover:text-fg aria-disabled:hover:bg-transparent"
                  >
                    <Plus size={11} strokeWidth={1.75} aria-hidden="true" />
                    {launching === tool.kind ? `Starting ${tool.label}…` : tool.label}
                  </button>
                )}
              </Tooltip>
            );
          })
        )}
        <span className="flex-1" />
        {currentTool?.version && <span className="min-w-0 truncate font-mono text-[12px] text-fg-3">{currentTool.version}</span>}
      </div>
      {error && <InlineError className="mx-4 my-2">{error}</InlineError>}

      <div ref={area} className="flex min-h-0 flex-1 flex-col">
        {terminals.map((terminal) => (
          <div
            key={terminal.id}
            role="tabpanel"
            id={panelId(PREFIX, terminal.id)}
            aria-labelledby={tabId(PREFIX, terminal.id)}
            hidden={terminal.id !== current?.id}
            className="min-h-0 flex-1 flex-col [&:not([hidden])]:flex"
          >
            {terminal.commandCapture === "unavailable" && (
              <p className="m-0 shrink-0 border-b border-line px-4 py-1 text-[12px] leading-5 text-fg-2">
                Commands typed in this shell are not recorded. Fledge could not hook into it; it still sees file changes.
              </p>
            )}
            <TerminalView
              terminal={terminal}
              active={terminal.id === current?.id}
              onExit={() => setExited((set) => (set.has(terminal.id) ? set : new Set(set).add(terminal.id)))}
            />
          </div>
        ))}
        {terminals.length === 0 &&
          (existing.state.status === "error" ? (
            <div role="alert" className="px-4 py-4">
              <p className="m-0 font-medium text-fail">Could not list the terminals</p>
              <p className="m-0 text-fg-2">{errorMessage(existing.state.error)}</p>
              <Button className="mt-2" onClick={() => existing.reload()}>
                Try again
              </Button>
            </div>
          ) : existing.state.status === "loading" ? (
            <p role="status" className="m-0 px-4 py-4 text-fg-3">
              Loading terminals…
            </p>
          ) : (
            <div className="px-4 py-4">
              <p className="m-0 font-medium">No agent running</p>
              <p className="m-0 text-fg-2">Open Claude Code or another tool from the bar above. Each runs in the workspace folder.</p>
            </div>
          ))}
      </div>

      <Splitter
        direction="y"
        label="Resize the session feed"
        value={feedHeight}
        min={64}
        max={400}
        invert
        onChange={(height) => {
          setFeedHeight(height);
          if (!feedOpen) setFeedOpen(true);
        }}
        onReset={() => setFeedHeight(FEED_DEFAULT)}
      />
      <SessionFeed events={events} count={eventCount} height={feedHeight} open={feedOpen} onToggle={() => setFeedOpen(!feedOpen)} />

      <Dialog
        open={confirming !== null}
        onClose={() => setConfirming(null)}
        busy={closing}
        title="Close this terminal?"
        actions={
          <>
            <Button onClick={() => setConfirming(null)} disabled={closing}>
              Keep it open
            </Button>
            <Button variant="danger" onClick={() => confirming && void remove(confirming)} disabled={closing}>
              {closing ? "Closing…" : "Close and stop it"}
            </Button>
          </>
        }
      >
        {confirming?.title ?? "This terminal"} is still running. Closing the tab stops the program.
      </Dialog>
    </section>
  );
}
