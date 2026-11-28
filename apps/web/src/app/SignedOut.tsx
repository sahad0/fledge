import { Logo } from "../components/ui/Logo.tsx";

/** Shown when the page has no UI token: Fledge must be opened from the desktop app or the CLI. */
export function SignedOut({ reason }: { reason: "missing" | "expired" }) {
  return (
    <main className="grid h-full place-items-center p-6">
      <div className="w-full max-w-[420px] rounded-card border border-line bg-surface p-7">
        <Logo asLink={false} />
        <h1 className="mt-5 mb-2 text-[18px] font-semibold">Open Fledge from the app</h1>
        <p className="m-0 text-[13.5px] text-muted">
          {reason === "expired"
            ? "This window is no longer signed in to the Fledge server, which happens when the server restarts."
            : "This page needs a private link that only the Fledge app can give it."}{" "}
          Start Fledge on this computer and use the window or link it opens.
        </p>
        <p className="mt-4 mb-0 text-[12.5px] text-muted">Everything stays on this computer. Nothing is sent anywhere else.</p>
      </div>
    </main>
  );
}
