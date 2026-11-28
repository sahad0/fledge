import { useEffect, useRef, useState } from "react";
import type { TerminalInfo, TerminalServerMessage } from "@fledge/core";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";

import { useClient } from "../../api/context.tsx";
import { useReconnectingSocket } from "../../hooks/useReconnectingSocket.ts";

const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/** xterm colours from the Workbench tokens; ANSI hues are muted to sit with the rest of the UI. */
function terminalTheme() {
  return {
    background: token("--bg-0"),
    foreground: "#d4d3cf",
    cursor: token("--text"),
    cursorAccent: token("--bg-0"),
    selectionBackground: "#3d3a52",
    black: token("--bg-2"),
    red: token("--fail"),
    green: token("--pass"),
    yellow: token("--warn"),
    blue: token("--human"),
    magenta: token("--agent"),
    cyan: "#7fb8b0",
    white: token("--text-2"),
    brightBlack: token("--text-3"),
    brightRed: "#f08a80",
    brightGreen: "#74d3a2",
    brightYellow: "#ebbb63",
    brightBlue: "#86c4d6",
    brightMagenta: "#bfb2ea",
    brightCyan: "#9ccbc4",
    brightWhite: token("--text"),
  };
}

/**
 * One xterm.js terminal wired to /ws/terminals/:id. The server repaints with a snapshot on every
 * connect, so a reconnect resets the screen first. Stays mounted while hidden to keep its buffer.
 */
export function TerminalView({ terminal, active, onExit }: { terminal: TerminalInfo; active: boolean; onExit: (exitCode: number | null) => void }) {
  const client = useClient();
  const box = useRef<HTMLDivElement>(null);
  const term = useRef<Terminal | null>(null);
  const fit = useRef<FitAddon | null>(null);
  const onExitRef = useRef(onExit);
  onExitRef.current = onExit;
  // Once the process has exited there is nothing more to stream, so the socket is let go.
  const [ended, setEnded] = useState(false);
  const exited = (code: number | null) => {
    setEnded(true);
    onExitRef.current(code);
  };

  const { status, send } = useReconnectingSocket(
    ended ? null : terminal.id,
    () => client.terminalSocket(terminal.id),
    (raw) => {
      let message: TerminalServerMessage;
      try {
        message = JSON.parse(raw) as TerminalServerMessage;
      } catch {
        return;
      }
      const screen = term.current;
      if (screen === null) return;
      if (message.type === "snapshot") {
        screen.reset();
        screen.write(message.data);
        const current = fit.current?.proposeDimensions();
        if (current && current.cols >= 10 && current.rows >= 2) {
          sendRef.current(JSON.stringify({ type: "resize", cols: current.cols, rows: current.rows }));
        }
        if (message.terminal.status === "exited") exited(message.terminal.exitCode);
      } else if (message.type === "output") {
        screen.write(message.data);
      } else {
        screen.write(`\r\n\x1b[90m[Process exited with code ${message.exitCode}]\x1b[0m\r\n`);
        exited(message.exitCode);
      }
    },
  );
  const sendRef = useRef(send);
  sendRef.current = send;

  useEffect(() => {
    const element = box.current;
    if (element === null) return;
    const screen = new Terminal({
      fontFamily: '"IBM Plex Mono", ui-monospace, Consolas, monospace',
      fontSize: 12.5,
      lineHeight: 1.5,
      cursorBlink: false,
      scrollback: 5000,
      allowProposedApi: false,
      theme: terminalTheme(),
    });
    const fitAddon = new FitAddon();
    screen.loadAddon(fitAddon);
    screen.open(element);
    term.current = screen;
    fit.current = fitAddon;

    const input = screen.onData((data) => sendRef.current(JSON.stringify({ type: "input", data })));
    const resize = screen.onResize(({ cols, rows }) => {
      if (cols >= 10 && rows >= 2) sendRef.current(JSON.stringify({ type: "resize", cols, rows }));
    });

    let frame = 0;
    const refit = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (element.offsetWidth > 0 && element.offsetHeight > 0) fitAddon.fit();
      });
    };
    const observer = new ResizeObserver(refit);
    observer.observe(element);
    // Cell size is measured from the font, so measure again once Plex Mono has loaded.
    void document.fonts.load('12.5px "IBM Plex Mono"').then(() => {
      if (term.current !== screen) return;
      screen.options.fontFamily = '"IBM Plex Mono", ui-monospace, Consolas, monospace';
      refit();
    });

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      input.dispose();
      resize.dispose();
      screen.dispose();
      term.current = null;
      fit.current = null;
    };
  }, []);

  useEffect(() => {
    if (!active) return;
    const element = box.current;
    if (element !== null && element.offsetWidth > 0) fit.current?.fit();
    term.current?.focus();
  }, [active]);

  return (
    <div className="relative min-h-0 flex-1">
      <div ref={box} className="fl-terminal absolute inset-0 py-3 pr-1 pl-4" aria-label={`${terminal.title} terminal`} />
      {status === "reconnecting" && (
        <p role="status" className="absolute top-0 right-0 m-0 border-b border-l border-line bg-panel px-2 font-mono text-[11.5px] text-warn">
          reconnecting
        </p>
      )}
    </div>
  );
}
