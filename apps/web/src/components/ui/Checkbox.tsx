import { Check } from "lucide-react";
import type { ReactNode } from "react";

/** A native checkbox styled like the design's rounded boxes; the whole row is the label. */
export function Checkbox({ checked, onChange, children }: { checked: boolean; onChange: (checked: boolean) => void; children: ReactNode }) {
  return (
    <label className="group flex cursor-pointer items-start gap-2 rounded-md py-[3px] text-[13px]">
      <span className="relative mt-[2px] grid size-[15px] shrink-0 place-items-center">
        <input
          type="checkbox"
          checked={checked}
          onChange={(event) => onChange(event.target.checked)}
          className="peer absolute inset-0 m-0 cursor-pointer appearance-none rounded border-[1.5px] border-line-strong bg-surface checked:border-accent checked:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]"
        />
        <Check size={11} strokeWidth={3} className="pointer-events-none relative hidden text-white peer-checked:block" aria-hidden="true" />
      </span>
      <span className={checked ? "text-muted line-through decoration-line-strong" : ""}>{children}</span>
    </label>
  );
}
