import { useEffect, useId, useRef, useState } from "react";
import type { ToolInfo } from "@fledge/core";
import { ExternalLink } from "lucide-react";

import { Button } from "../../components/ui/Button.tsx";

/**
 * A missing tool in the launcher bar: the button opens a small flat panel with the tool's official
 * install command to copy, its install page, and "Check again". Fledge never runs the command.
 */
export function InstallPopover({ tool, checking, onCheckAgain }: { tool: ToolInfo; checking: boolean; onCheckAgain: () => void }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [checked, setChecked] = useState(false);
  const panelId = useId();
  const titleId = useId();
  const root = useRef<HTMLSpanElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const command = useRef<HTMLElement>(null);

  // Closes on a click outside or Escape, like any disclosure; document listeners are external state.
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const copy = async () => {
    if (tool.installCommand === null) return;
    try {
      await navigator.clipboard.writeText(tool.installCommand);
      setCopied(true);
    } catch {
      // No clipboard access (an http page, or permission denied): select the text to copy by hand.
      const node = command.current;
      if (node !== null) window.getSelection()?.selectAllChildren(node);
    }
  };

  return (
    <span ref={root} className="relative inline-flex">
      <button
        ref={trigger}
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => {
          setOpen(!open);
          setCopied(false);
          setChecked(false);
        }}
        className="flex h-6 items-center gap-1 rounded px-2 whitespace-nowrap text-fg-3 hover:bg-raised hover:text-fg-2 aria-expanded:bg-raised aria-expanded:text-fg-2"
      >
        {tool.label}
        <span className="text-[12px]">not installed</span>
      </button>
      {open && (
        <div
          id={panelId}
          role="region"
          aria-labelledby={titleId}
          className="absolute top-[calc(100%_+_4px)] left-0 z-50 w-[340px] border border-line-2 bg-panel p-3 text-[13px] leading-5"
        >
          <p id={titleId} className="m-0 font-medium">
            {tool.label} is not installed
          </p>
          <p className="m-0 text-fg-2">Install it from a terminal, then check again.</p>
          {tool.installCommand !== null && (
            <div className="mt-2 flex gap-2">
              <code ref={command} className="flex h-7 min-w-0 flex-1 items-center overflow-x-auto rounded border border-line bg-base px-2 font-mono text-[12px] whitespace-nowrap text-fg">
                {tool.installCommand}
              </code>
              <Button onClick={() => void copy()} aria-label={copied ? "Copied the install command" : "Copy the install command"}>
                {copied ? "Copied" : "Copy"}
              </Button>
            </div>
          )}
          <div className="mt-3 flex items-center gap-3">
            {tool.installUrl !== null && (
              <a href={tool.installUrl} target="_blank" rel="noreferrer" className="flex items-center gap-1 text-fg-2 underline hover:text-fg">
                Install guide
                <ExternalLink size={11} strokeWidth={1.75} aria-hidden="true" />
                <span className="sr-only">(opens in a new tab)</span>
              </a>
            )}
            <span className="flex-1" />
            <Button
              onClick={() => {
                setChecked(true);
                onCheckAgain();
              }}
              disabled={checking}
            >
              {checking ? "Checking…" : "Check again"}
            </Button>
          </div>
          {checked && !checking && (
            <p role="status" className="mt-2 mb-0 text-fg-2">
              Still not found. Fledge looks for tools on your PATH and remembers the answer for a minute.
            </p>
          )}
        </div>
      )}
    </span>
  );
}
