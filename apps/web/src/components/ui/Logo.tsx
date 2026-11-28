import { Link } from "react-router";

/** The green feather mark and lowercase wordmark. Links home unless `asLink` is false. */
export function Logo({ asLink = true }: { asLink?: boolean }) {
  const content = (
    <>
      <span className="grid size-[26px] place-items-center rounded-lg bg-accent" aria-hidden="true">
        <svg width="15" height="15" viewBox="0 0 16 16">
          <path d="M3 13c0-6 4-10 10-10-1 6-4 9-8 9.5L3 13z" fill="#fff" />
        </svg>
      </span>
      <span className="text-[17px] font-bold tracking-[-0.02em]">fledge</span>
    </>
  );
  if (!asLink) return <span className="flex shrink-0 items-center gap-2">{content}</span>;
  return (
    <Link to="/" className="flex shrink-0 items-center gap-2 rounded-lg text-ink no-underline" aria-label="fledge, all sessions">
      {content}
    </Link>
  );
}
