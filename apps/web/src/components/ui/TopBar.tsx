import type { ReactNode } from "react";

import { Logo } from "./Logo.tsx";

/** The white 54px bar from the design: logo, a divider, a title block, then right-side actions. */
export function TopBar({ title, subtitle, children }: { title?: ReactNode; subtitle?: ReactNode; children?: ReactNode }) {
  return (
    <header className="flex h-[54px] shrink-0 items-center gap-3.5 border-b border-line bg-surface px-[18px]">
      <Logo />
      {title !== undefined && (
        <>
          <div className="h-[22px] w-px shrink-0 bg-line" aria-hidden="true" />
          <div className="min-w-0">
            <h1 className="m-0 truncate text-[14px] font-semibold">{title}</h1>
            {subtitle && <div className="truncate text-[12.5px] text-muted">{subtitle}</div>}
          </div>
        </>
      )}
      <div className="flex-1" />
      <div className="flex shrink-0 items-center gap-2.5">{children}</div>
    </header>
  );
}
