import type { ReactNode } from "react";
import { AlertTriangle } from "lucide-react";

import { errorMessage } from "../../api/errors.ts";
import { cx } from "../../lib/cx.ts";
import { Button } from "./Button.tsx";

/** Static placeholder lines; no shimmer, so nothing animates while data loads. */
export function Skeleton({ lines = 3, className }: { lines?: number; className?: string }) {
  return (
    <div aria-hidden="true" className={cx("flex flex-col gap-2.5", className)}>
      {Array.from({ length: lines }, (_, index) => (
        <div key={index} className="h-3 rounded bg-paper" style={{ width: `${92 - ((index * 17) % 40)}%` }} />
      ))}
    </div>
  );
}

export function LoadingState({ label, lines = 3, className }: { label: string; lines?: number; className?: string }) {
  return (
    <div role="status" className={cx("p-4", className)}>
      <span className="sr-only">{label}</span>
      <Skeleton lines={lines} />
    </div>
  );
}

export function EmptyState({ title, children, action, className }: { title: string; children?: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div className={cx("flex flex-col items-center justify-center gap-1.5 p-6 text-center", className)}>
      <p className="m-0 font-semibold">{title}</p>
      {children && <div className="max-w-[360px] text-[13px] text-muted">{children}</div>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

export function ErrorState({ error, onRetry, title = "Could not load this", className }: { error: unknown; onRetry?: () => void; title?: string; className?: string }) {
  return (
    <div role="alert" className={cx("flex flex-col items-center justify-center gap-1.5 p-6 text-center", className)}>
      <AlertTriangle size={18} className="text-fail" aria-hidden="true" />
      <p className="m-0 font-semibold">{title}</p>
      <p className="m-0 max-w-[380px] text-[13px] text-muted">{errorMessage(error)}</p>
      {onRetry && (
        <Button size="sm" className="mt-2" onClick={onRetry}>
          Try again
        </Button>
      )}
    </div>
  );
}

/** Inline error line for forms and panels. */
export function InlineError({ children }: { children: ReactNode }) {
  return (
    <div role="alert" className="flex items-start gap-2 rounded-lg bg-fail-soft px-3 py-2 text-[13px] text-fail-ink">
      <AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
      <div>{children}</div>
    </div>
  );
}
