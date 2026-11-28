import { Link } from "react-router";

export function FeatherMark({ className = "size-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true" className={className}>
      <path d="M2.5 13.5 13.5 2.5" />
      <path d="M5 11c-.6-4.4 2.6-7.8 8.5-8.5" />
      <path d="M5 11c4.4.6 7.8-2.6 8.5-8.5" />
    </svg>
  );
}

/** The feather mark and lowercase wordmark. Links home unless `asLink` is false. */
export function Logo({ asLink = true }: { asLink?: boolean }) {
  const content = (
    <>
      <FeatherMark />
      <span className="text-[15px] leading-none font-semibold tracking-[-0.01em]">fledge</span>
    </>
  );
  if (!asLink) return <span className="flex shrink-0 items-center gap-2 text-fg">{content}</span>;
  return (
    <Link to="/" className="flex shrink-0 items-center gap-2 text-fg no-underline" aria-label="fledge, all sessions">
      {content}
    </Link>
  );
}
