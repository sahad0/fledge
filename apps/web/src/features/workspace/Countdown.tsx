import { Pill } from "../../components/ui/Pill.tsx";
import { useNow } from "../../hooks/useNow.ts";
import { formatCountdown } from "../../lib/format.ts";

/** Time left against the task's limit, counted from session start. It informs; it does not stop work. */
export function Countdown({ startedAt, limitMinutes }: { startedAt: string; limitMinutes: number }) {
  const now = useNow(1000);
  const remaining = Date.parse(startedAt) + limitMinutes * 60_000 - now;
  const tone = remaining < 0 ? "fail" : remaining < 5 * 60_000 ? "warn" : "outline";
  return (
    <Pill tone={tone} title={`${limitMinutes} minute time limit`}>
      <span className="sr-only">Time limit: </span>
      {formatCountdown(remaining)}
    </Pill>
  );
}
