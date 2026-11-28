import type { ComponentProps, ReactNode } from "react";

import { cx } from "../../lib/cx.ts";

export function Card({ className, children, ...rest }: ComponentProps<"section">) {
  return (
    <section className={cx("flex min-h-0 flex-col overflow-hidden rounded-card border border-line bg-surface", className)} {...rest}>
      {children}
    </section>
  );
}

/** The small uppercase heading strip from the design, with optional actions on the right. */
export function CardHeader({ title, id, actions, level = 2 }: { title: ReactNode; id?: string; actions?: ReactNode; level?: 2 | 3 }) {
  const Heading = level === 2 ? "h2" : "h3";
  return (
    <div className="flex min-h-[41px] shrink-0 items-center gap-2 border-b border-line px-3.5">
      <Heading id={id} className="m-0 flex-1 py-2.5 text-[11.5px] font-semibold tracking-[0.06em] text-muted uppercase">
        {title}
      </Heading>
      {actions}
    </div>
  );
}
