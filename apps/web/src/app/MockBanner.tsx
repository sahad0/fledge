/** A thin strip so nobody mistakes the sample data for a real session. */
export function MockBanner() {
  return (
    <div className="no-print flex h-5 shrink-0 items-center justify-center border-b border-line bg-base font-mono text-[11px] text-warn">
      mock mode: sample data, not connected to a Fledge server
    </div>
  );
}
