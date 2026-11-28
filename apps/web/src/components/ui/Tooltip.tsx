import { useId, type ReactNode } from "react";

import { cx } from "../../lib/cx.ts";

/**
 * A short hint shown on hover and keyboard focus. The trigger receives `aria-describedby`, so
 * screen readers announce the hint too. Keep the trigger focusable (use aria-disabled, not
 * disabled, on buttons that explain why they are unavailable).
 */
export function Tooltip({
  content,
  children,
  align = "center",
}: {
  content: ReactNode;
  children: (describedBy: { "aria-describedby": string }) => ReactNode;
  align?: "start" | "center" | "end";
}) {
  const id = useId();
  return (
    <span className="group/tip relative inline-flex">
      {children({ "aria-describedby": id })}
      <span
        role="tooltip"
        id={id}
        className={cx(
          "pointer-events-none invisible absolute top-[calc(100%_+_6px)] z-50 w-max max-w-[260px] rounded-lg bg-ink px-2.5 py-1.5 text-[12px] leading-snug font-normal text-white opacity-0",
          "group-focus-within/tip:visible group-focus-within/tip:opacity-100 group-hover/tip:visible group-hover/tip:opacity-100",
          align === "start" && "left-0",
          align === "center" && "left-1/2 -translate-x-1/2",
          align === "end" && "right-0",
        )}
      >
        {content}
      </span>
    </span>
  );
}
