import { useRef, type KeyboardEvent, type ReactNode } from "react";
import { X } from "lucide-react";

import { cx } from "../../lib/cx.ts";

export interface TabItem {
  readonly id: string;
  readonly label: ReactNode;
  /** Plain-text name, used for the close button's label and as a tooltip. */
  readonly name: string;
  /** Shown after the label, for example an unsaved dot or an agent state. */
  readonly badge?: ReactNode;
  readonly onClose?: () => void;
}

export const tabId = (prefix: string, id: string) => `${prefix}-tab-${id}`;
export const panelId = (prefix: string, id: string) => `${prefix}-panel-${id}`;

/**
 * A 36px strip of flat tabs; the selected one sits on the pane colour with a 2px underline.
 * Arrow keys move between tabs; closable tabs close with Delete or their small button.
 */
export function Tabs({
  items,
  value,
  onChange,
  label,
  idPrefix,
  trailing,
}: {
  items: ReadonlyArray<TabItem>;
  value: string | null;
  onChange: (id: string) => void;
  label: string;
  idPrefix: string;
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

  return (
    <div className="flex h-9 shrink-0 items-stretch border-b border-line bg-panel">
      <div role="tablist" aria-label={label} className="flex min-w-0 items-stretch overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {items.map((item, index) => {
          const selected = item.id === value;
          const focusable = selected || (index === 0 && !items.some((other) => other.id === value));
          return (
            <div
              key={item.id}
              className={cx(
                "relative flex shrink-0 items-center border-r border-line",
                selected ? "bg-base text-fg after:absolute after:inset-x-0 after:-bottom-px after:h-0.5 after:bg-fg" : "text-fg-2 hover:text-fg",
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
                className={cx("flex h-full max-w-[260px] items-center gap-2 outline-offset-[-2px]", item.onClose ? "pr-1 pl-4" : "px-4")}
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
                  className="mr-2 inline-grid size-5 place-items-center rounded text-fg-3 hover:bg-raised hover:text-fg"
                >
                  <X size={11} aria-hidden="true" />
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
