import type { ButtonHTMLAttributes, ReactNode } from "react";

import { cx } from "../../lib/cx.ts";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly variant?: ButtonVariant;
  /** A key hint shown after the label, for example "F5". */
  readonly shortcut?: string;
}

const VARIANTS: Record<ButtonVariant, string> = {
  primary: "border-fg bg-fg font-semibold text-[#121212] enabled:hover:bg-white",
  secondary: "border-line-2 bg-transparent font-medium text-fg enabled:hover:bg-raised",
  ghost: "border-transparent bg-transparent font-medium text-fg-2 enabled:hover:text-fg",
  danger: "border-fail bg-transparent font-medium text-fail enabled:hover:bg-raised",
};

/** One primary button per screen; everything else is secondary or ghost. */
export function Button({ variant = "secondary", shortcut, className, children, type = "button", ...rest }: ButtonProps) {
  return (
    <button
      type={type}
      className={cx(
        "inline-flex h-7 shrink-0 items-center justify-center gap-2 rounded border px-3 text-[13px] leading-none whitespace-nowrap",
        "disabled:opacity-50 aria-disabled:opacity-50",
        VARIANTS[variant],
        className,
      )}
      {...rest}
    >
      {children}
      {shortcut && <kbd className={cx("font-mono text-[11px] font-normal", variant === "primary" ? "text-[#55544f]" : "text-fg-3")}>{shortcut}</kbd>}
    </button>
  );
}

/** Square button for a single icon; `label` is its accessible name and tooltip. */
export function IconButton({
  label,
  icon,
  className,
  ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & { label: string; icon: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={cx("inline-grid size-6 shrink-0 place-items-center rounded text-fg-3 hover:bg-raised hover:text-fg disabled:opacity-50", className)}
      {...rest}
    >
      {icon}
    </button>
  );
}
