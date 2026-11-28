/** A thin strip so nobody mistakes the sample data for a real session. */
export function MockBanner() {
  return (
    <div className="shrink-0 bg-warn-soft px-[18px] py-1 text-center text-[12px] font-semibold text-warn-ink">
      Sample data. This is mock mode, not connected to a Fledge server.
    </div>
  );
}
