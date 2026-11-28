import type { ReactNode } from "react";

import { errorMessage } from "../../api/errors.ts";
import { cx } from "../../lib/cx.ts";
import { Button } from "./Button.tsx";

/** Static placeholder lines; no shimmer, so nothing animates while data loads. */
export function LoadingState({ label, lines = 3, className, tone = "dark" }: { label: string; lines?: number; className?: string; tone?: "dark" | "paper" }) {
  return (
    <div role="status" className={cx("flex flex-col gap-3 p-4", className)}>
      <span className="sr-only">{label}</span>
      {Array.from({ length: lines }, (_, index) => (
        <div
          key={index}
          aria-hidden="true"
          className={cx("h-2", tone === "dark" ? "bg-raised" : "bg-rule/60")}
          style={{ width: `${92 - ((index * 17) % 40)}%` }}
        />
      ))}
    </div>
  );
}

export function EmptyState({ title, children, className }: { title: string; children?: ReactNode; className?: string }) {
  return (
    <div className={cx("flex flex-col items-start justify-center gap-1 p-4", className)}>
      <p className="m-0 font-medium text-fg">{title}</p>
      {children && <div className="max-w-[360px] text-fg-2">{children}</div>}
    </div>
  );
}

export function ErrorState({ error, onRetry, title = "Could not load this", className }: { error: unknown; onRetry?: () => void; title?: string; className?: string }) {
  return (
    <div role="alert" className={cx("flex flex-col items-start gap-1 p-4", className)}>
      <p className="m-0 font-medium text-fail">{title}</p>
      <p className="m-0 max-w-[420px] text-fg-2">{errorMessage(error)}</p>
      {onRetry && (
        <Button className="mt-2" onClick={onRetry}>
          Try again
        </Button>
      )}
    </div>
  );
}

/** One error line for forms and panels: a fail-coloured rule, not a coloured box. */
export function InlineError({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div role="alert" className={cx("border-l-2 border-fail pl-3 text-fg", className)}>
      {children}
    </div>
  );
}
