import { useRef, type KeyboardEvent, type ReactNode } from "react";
import { X } from "lucide-react";

import { cx } from "../../lib/cx.ts";

export interface TabItem {
  readonly id: string;
  readonly label: ReactNode;
  /** Plain-text name, used for the close button's label and as a tooltip. */
  readonly name: string;
  /** Shown after the label, for example an unsaved-changes dot. */
  readonly badge?: ReactNode;
  readonly onClose?: () => void;
}

export const tabId = (prefix: string, id: string) => `${prefix}-tab-${id}`;
export const panelId = (prefix: string, id: string) => `${prefix}-panel-${id}`;

/**
 * A tablist with arrow-key navigation. Closable tabs close with Delete, or with the small button
 * for pointer users. `tone="dark"` sits on the terminal panel.
 */
export function Tabs({
  items,
  value,
  onChange,
  label,
  idPrefix,
  tone = "light",
  trailing,
}: {
  items: ReadonlyArray<TabItem>;
  value: string | null;
  onChange: (id: string) => void;
  label: string;
  idPrefix: string;
  tone?: "light" | "dark";
  trailing?: ReactNode;
}) {
  const refs = useRef(new Map<string, HTMLButtonElement>());

  const focusAt = (index: number) => {
    const item = items[(index + items.length) % items.length];
    if (item === undefined) return;
    onChange(item.id);
    refs.current.get(item.id)?.focus();
  };

  const onKeyDown = (event: KeyboardEvent, index: number, item: TabItem) => {
    if (event.key === "ArrowRight") focusAt(index + 1);
    else if (event.key === "ArrowLeft") focusAt(index - 1);
    else if (event.key === "Home") focusAt(0);
    else if (event.key === "End") focusAt(items.length - 1);
    else if (event.key === "Delete" && item.onClose) item.onClose();
    else return;
    event.preventDefault();
  };

  const dark = tone === "dark";
  return (
    <div
      className={cx(
        "flex shrink-0 items-end gap-0.5 overflow-x-auto px-2 pt-1.5",
        // An inset shadow, not a border, draws the baseline so the selected tab can cover it.
        dark ? "bg-term-raised" : "bg-paper shadow-[inset_0_-1px_0_var(--line)]",
      )}
    >
      <div role="tablist" aria-label={label} className="flex min-w-0 items-end gap-0.5">
        {items.map((item, index) => {
          const selected = item.id === value;
          // With nothing selected, the first tab still takes keyboard focus.
          const focusable = selected || (index === 0 && !items.some((other) => other.id === value));
          return (
            <div
              key={item.id}
              className={cx(
                "group relative flex shrink-0 items-center rounded-t-lg",
                dark
                  ? selected
                    ? "bg-term text-term-ink"
                    : "text-term-muted hover:text-term-ink"
                  : selected
                    ? "border border-b-0 border-line bg-surface text-ink"
                    : "border border-b-0 border-transparent text-muted hover:text-ink",
              )}
            >
              <button
                ref={(node) => {
                  if (node) refs.current.set(item.id, node);
                  else refs.current.delete(item.id);
                }}
                type="button"
                role="tab"
                id={tabId(idPrefix, item.id)}
                aria-selected={selected}
                aria-controls={panelId(idPrefix, item.id)}
                aria-keyshortcuts={item.onClose ? "Delete" : undefined}
                tabIndex={focusable ? 0 : -1}
                title={item.name}
                onClick={() => onChange(item.id)}
                onKeyDown={(event) => onKeyDown(event, index, item)}
                className={cx(
                  "flex max-w-[220px] items-center gap-1.5 rounded-t-lg py-[7px] text-[13px] outline-offset-[-2px]",
                  item.onClose ? "pr-1 pl-3" : "px-3",
                  selected && "font-semibold",
                )}
              >
                <span className="truncate">{item.label}</span>
                {item.badge}
              </button>
              {item.onClose && (
                <button
                  type="button"
                  tabIndex={-1}
                  aria-label={`Close ${item.name}`}
                  title={`Close ${item.name}`}
                  onClick={item.onClose}
                  className={cx(
                    "mr-1.5 inline-grid size-5 place-items-center rounded",
                    dark ? "hover:bg-term-raised" : "hover:bg-paper",
                  )}
                >
                  <X size={13} aria-hidden="true" />
                </button>
              )}
            </div>
          );
        })}
      </div>
      {trailing}
    </div>
  );
}
