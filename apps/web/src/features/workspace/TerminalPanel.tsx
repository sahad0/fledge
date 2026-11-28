import { useRef, useState } from "react";
import type { TerminalInfo, TerminalKind } from "@fledge/core";

import { useClient } from "../../api/context.tsx";
import { errorMessage } from "../../api/errors.ts";
import { Button } from "../../components/ui/Button.tsx";
import { Card, CardHeader } from "../../components/ui/Card.tsx";
import { Dialog } from "../../components/ui/Dialog.tsx";
import { InlineError, LoadingState } from "../../components/ui/States.tsx";
import { panelId, tabId, Tabs } from "../../components/ui/Tabs.tsx";
import { useAsync } from "../../hooks/useAsync.ts";
import { LaunchChips } from "./LaunchChips.tsx";
import { TerminalView } from "./TerminalView.tsx";

const PREFIX = "term";

/** Rough terminal size for a new pty, so the first screen is drawn at about the right width. */
function estimateSize(element: HTMLElement | null): { cols?: number; rows?: number } {
  if (element === null || element.offsetWidth === 0) return {};
  const cols = Math.floor((element.offsetWidth - 24) / 7.8);
  const rows = Math.floor((element.offsetHeight - 20) / 16.25);
  return cols >= 10 && rows >= 2 ? { cols: Math.min(cols, 1000), rows: Math.min(rows, 500) } : {};
}

/** Right card: tool launcher chips, one tab per terminal, and the terminals themselves. */
export function TerminalPanel({ sessionId }: { sessionId: string }) {
  const client = useClient();
  const tools = useAsync(() => client.getTools(), [client]);
  const existing = useAsync(() => client.listTerminals(sessionId), [client, sessionId]);
  const [created, setCreated] = useState<ReadonlyArray<TerminalInfo>>([]);
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const [exited, setExited] = useState<ReadonlySet<string>>(new Set());
  const [active, setActive] = useState<string | null>(null);
  const [launching, setLaunching] = useState<TerminalKind | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<TerminalInfo | null>(null);
  const [closing, setClosing] = useState(false);
  const area = useRef<HTMLDivElement>(null);

  // The server keeps exited terminals listed; after a reload only the running ones come back.
  const restored = (existing.state.data?.terminals ?? []).filter((terminal) => terminal.status === "running");
  const terminals = [...restored, ...created].filter(
    (terminal, index, all) => !closed.has(terminal.id) && all.findIndex((other) => other.id === terminal.id) === index,
  );
  const current = terminals.find((terminal) => terminal.id === active) ?? terminals.at(-1) ?? null;
  const isRunning = (terminal: TerminalInfo) => terminal.status === "running" && !exited.has(terminal.id);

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

  return (
    <Card aria-labelledby="agents-heading" className="h-full">
      <CardHeader id="agents-heading" title="Agents and terminal" />
      {tools.state.status === "success" ? (
        <LaunchChips tools={tools.state.data.tools} activeKind={current?.kind ?? null} launching={launching} onLaunch={(kind) => void launch(kind)} />
      ) : tools.state.status === "error" ? (
        <div className="border-b border-line px-3 py-2 text-[12.5px] text-muted">
          Could not check which tools are installed.{" "}
          <button type="button" className="font-semibold text-accent-ink underline" onClick={() => tools.reload()}>
            Try again
          </button>
        </div>
      ) : (
        <LoadingState label="Checking installed tools" lines={1} className="border-b border-line py-3" />
      )}
      {error && (
        <div className="border-b border-line p-2.5">
          <InlineError>{error}</InlineError>
        </div>
      )}

      <div ref={area} className="flex min-h-0 flex-1 flex-col bg-term text-term-ink">
        {terminals.length > 0 && (
          <Tabs
            tone="dark"
            items={terminals.map((terminal) => ({
              id: terminal.id,
              name: terminal.title,
              label: terminal.title,
              badge: isRunning(terminal) ? undefined : <span className="text-[11.5px] font-normal text-term-muted">exited</span>,
              onClose: () => requestClose(terminal),
            }))}
            value={current?.id ?? null}
            onChange={setActive}
            label="Terminals"
            idPrefix={PREFIX}
          />
        )}
        {terminals.map((terminal) => (
          <div
            key={terminal.id}
            role="tabpanel"
            id={panelId(PREFIX, terminal.id)}
            aria-labelledby={tabId(PREFIX, terminal.id)}
            hidden={terminal.id !== current?.id}
            className="min-h-0 flex-1 flex-col [&:not([hidden])]:flex"
          >
            <TerminalView
              terminal={terminal}
              active={terminal.id === current?.id}
              onExit={() => setExited((set) => (set.has(terminal.id) ? set : new Set(set).add(terminal.id)))}
            />
          </div>
        ))}
        {terminals.length === 0 &&
          (existing.state.status === "error" ? (
            <div role="alert" className="flex flex-1 flex-col items-center justify-center gap-1.5 p-6 text-center">
              <p className="m-0 font-semibold">Could not list the terminals</p>
              <p className="m-0 max-w-[300px] text-[13px] text-term-muted">{errorMessage(existing.state.error)}</p>
              <button type="button" className="mt-1 text-[13px] font-semibold text-term-ink underline" onClick={() => existing.reload()}>
                Try again
              </button>
            </div>
          ) : existing.state.status === "loading" ? (
            <p role="status" className="m-0 p-4 text-[13px] text-term-muted">
              Loading terminals…
            </p>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-1.5 p-6 text-center">
              <p className="m-0 font-semibold">No terminal open</p>
              <p className="m-0 max-w-[300px] text-[13px] text-term-muted">
                Start an agent or a plain shell above. Each one opens here in its own tab, inside the workspace folder.
              </p>
            </div>
          ))}
      </div>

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
        {confirming?.title ?? "This terminal"} is still running. Closing the tab stops the program, and anything it was doing is
        lost.
      </Dialog>
    </Card>
  );
}
