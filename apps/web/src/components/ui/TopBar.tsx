import type { ReactNode } from "react";

import { Logo } from "./Logo.tsx";

/**
 * The 40px bar over every screen: wordmark, then `title`, then right-side `children`. With
 * `brandWidth` the wordmark cell lines up with the sidebar below it.
 */
export function TopBar({ title, children, brandWidth }: { title?: ReactNode; children?: ReactNode; brandWidth?: number }) {
  return (
    <header className="no-print flex h-10 shrink-0 items-center border-b border-line bg-panel">
      <div
        className={brandWidth === undefined ? "flex h-full items-center px-4" : "flex h-full shrink-0 items-center border-r border-line px-4"}
        style={brandWidth === undefined ? undefined : { width: brandWidth }}
      >
        <Logo />
      </div>
      {title !== undefined && <div className="flex h-full min-w-0 items-center gap-3 px-4">{title}</div>}
      <div className="flex-1" />
      <div className="flex h-full shrink-0 items-center gap-3 px-4">{children}</div>
    </header>
  );
}
