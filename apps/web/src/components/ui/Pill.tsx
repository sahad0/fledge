import type { HTMLAttributes } from "react";

import { cx } from "../../lib/cx.ts";

export type PillTone = "accent" | "neutral" | "outline" | "warn" | "fail";

const TONES: Record<PillTone, string> = {
  accent: "bg-accent-soft text-accent-ink",
  neutral: "bg-paper text-muted border border-line",
  outline: "bg-paper text-ink border border-line",
  warn: "bg-warn-soft text-warn-ink",
  fail: "bg-fail-soft text-fail-ink",
};

const DOTS: Record<PillTone, string> = {
  accent: "bg-accent",
  neutral: "bg-faint",
  outline: "bg-faint",
  warn: "bg-warn",
  fail: "bg-fail",
};

export function Pill({ tone = "neutral", dot = false, className, children, ...rest }: HTMLAttributes<HTMLSpanElement> & { tone?: PillTone; dot?: boolean }) {
  return (
    <span
      className={cx(
        "inline-flex h-[26px] shrink-0 items-center gap-[7px] rounded-full px-2.5 text-[12.5px] font-semibold whitespace-nowrap tabular-nums",
        TONES[tone],
        className,
      )}
      {...rest}
    >
      {dot && <span aria-hidden="true" className={cx("size-2 rounded-full", DOTS[tone])} />}
      {children}
    </span>
  );
}

/** Small file tag from the tree: "changed", "new", "deleted". */
export function Tag({ tone, children }: { tone: "warn" | "accent" | "fail" | "neutral"; children: string }) {
  const tones = {
    warn: "bg-warn-soft text-warn-ink",
    accent: "bg-accent-soft text-accent-ink",
    fail: "bg-fail-soft text-fail-ink",
    neutral: "bg-paper text-muted",
  };
  return (
    <span className={cx("shrink-0 rounded-[5px] px-1.5 py-px font-sans text-[10.5px] leading-4 font-semibold", tones[tone])}>{children}</span>
  );
}
