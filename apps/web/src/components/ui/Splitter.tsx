import { useRef, type KeyboardEvent, type PointerEvent } from "react";

/**
 * A 1px hairline between two panes with a visible grip. Dragging reports the pointer's travel
 * since the drag began; arrow keys nudge by 16px; double-click or Enter resets.
 * `direction` is the axis the panes sit on: "x" for side by side, "y" for stacked.
 */
export function Splitter({
  direction,
  label,
  value,
  min,
  max,
  onChange,
  onReset,
  invert = false,
}: {
  direction: "x" | "y";
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
  onReset: () => void;
  /** True when the resized pane sits after the splitter, so dragging toward it shrinks it. */
  invert?: boolean;
}) {
  const drag = useRef<{ start: number; from: number } | null>(null);
  const clamp = (next: number) => Math.round(Math.min(max, Math.max(min, next)));
  const sign = invert ? -1 : 1;

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { start: direction === "x" ? event.clientX : event.clientY, from: value };
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current === null) return;
    const delta = (direction === "x" ? event.clientX : event.clientY) - drag.current.start;
    onChange(clamp(drag.current.from + sign * delta));
  };
  const onPointerUp = () => {
    drag.current = null;
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const back = direction === "x" ? "ArrowLeft" : "ArrowUp";
    const forward = direction === "x" ? "ArrowRight" : "ArrowDown";
    if (event.key === back) onChange(clamp(value - 16 * sign));
    else if (event.key === forward) onChange(clamp(value + 16 * sign));
    else if (event.key === "Enter") onReset();
    else return;
    event.preventDefault();
  };

  const vertical = direction === "x";
  return (
    <div
      role="separator"
      aria-label={label}
      aria-orientation={vertical ? "vertical" : "horizontal"}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      title="Drag to resize, double-click to reset"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDoubleClick={onReset}
      onKeyDown={onKeyDown}
      className={
        vertical
          ? "group relative z-10 w-px shrink-0 cursor-col-resize touch-none bg-line outline-none before:absolute before:inset-y-0 before:-left-1 before:w-[9px] after:absolute after:top-1/2 after:-left-px after:-mt-3 after:h-6 after:w-[3px] after:rounded-[1px] after:bg-line-2 hover:after:bg-fg-3 focus-visible:after:bg-fg"
          : "group relative z-10 h-px shrink-0 cursor-row-resize touch-none bg-line outline-none before:absolute before:inset-x-0 before:-top-1 before:h-[9px] after:absolute after:left-1/2 after:-top-px after:-ml-3 after:h-[3px] after:w-6 after:rounded-[1px] after:bg-line-2 hover:after:bg-fg-3 focus-visible:after:bg-fg"
      }
    />
  );
}
