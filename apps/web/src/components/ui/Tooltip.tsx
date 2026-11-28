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
          "pointer-events-none invisible absolute top-[calc(100%_+_4px)] z-50 w-max max-w-[280px] border border-line-2 bg-raised px-2 py-1 text-[12px] leading-4 font-normal text-fg",
          "group-focus-within/tip:visible group-hover/tip:visible",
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
