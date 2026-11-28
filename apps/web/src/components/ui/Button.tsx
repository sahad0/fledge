import type { ButtonHTMLAttributes, ReactNode } from "react";

import { cx } from "../../lib/cx.ts";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly variant?: ButtonVariant;
  readonly size?: "sm" | "md";
  readonly icon?: ReactNode;
}

const VARIANTS: Record<ButtonVariant, string> = {
  primary: "bg-accent border-accent text-white enabled:hover:bg-accent-hover enabled:hover:border-accent-hover",
  secondary: "bg-surface border-line text-ink enabled:hover:border-line-strong enabled:hover:bg-paper",
  ghost: "bg-transparent border-transparent text-muted enabled:hover:text-ink enabled:hover:bg-paper",
  danger: "bg-fail border-fail text-white enabled:hover:bg-fail-ink enabled:hover:border-fail-ink",
};

export function Button({ variant = "secondary", size = "md", icon, className, children, type = "button", ...rest }: ButtonProps) {
  return (
    <button
      type={type}
      className={cx(
        "inline-flex shrink-0 items-center justify-center gap-1.5 rounded-[9px] border font-semibold whitespace-nowrap transition-colors",
        "disabled:opacity-55",
        size === "sm" ? "h-7 px-2.5 text-[12.5px]" : "h-[34px] px-3.5 text-[13px]",
        VARIANTS[variant],
        className,
      )}
      {...rest}
    >
      {icon}
      {children}
    </button>
  );
}

/** Square button for a single icon; `label` is its accessible name and tooltip. */
export function IconButton({
  label,
  icon,
  className,
  tone = "light",
  ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & { label: string; icon: ReactNode; tone?: "light" | "dark" }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={cx(
        "inline-grid size-7 shrink-0 place-items-center rounded-md transition-colors disabled:opacity-55",
        tone === "dark" ? "text-term-muted hover:bg-term-raised hover:text-term-ink" : "text-muted hover:bg-paper hover:text-ink",
        className,
      )}
      {...rest}
    >
      {icon}
    </button>
  );
}
