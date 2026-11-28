import { Logo } from "../components/ui/Logo.tsx";

/** Shown when the page has no UI token: Fledge must be opened from the link the server prints. */
export function SignedOut({ reason }: { reason: "missing" | "expired" }) {
  return (
    <main className="mx-auto w-full max-w-[760px] px-4 pt-16">
      <Logo asLink={false} />
      <h1 className="mt-8 mb-0 text-[20px] leading-7 font-semibold">Open Fledge from its link</h1>
      <p className="mt-2 mb-0 max-w-[560px] text-[14px] leading-[22px] text-fg-2">
        {reason === "expired"
          ? "The Fledge server restarted, so this window is no longer signed in."
          : "This page needs the private link the Fledge server prints when it starts."}{" "}
        Start Fledge on this computer and open the link it shows.
      </p>
    </main>
  );
}
