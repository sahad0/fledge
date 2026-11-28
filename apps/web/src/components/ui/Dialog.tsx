import { useEffect, useId, useRef, type ReactNode } from "react";

/**
 * A modal on the native <dialog>, which traps focus, closes on Escape and restores focus to the
 * opener. Escape and backdrop clicks call `onClose` unless `busy` is set. Flat: a hairline box, no
 * shadow and no radius, like the panes behind it.
 */
export function Dialog({
  open,
  onClose,
  title,
  children,
  actions,
  busy = false,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children?: ReactNode;
  actions: ReactNode;
  busy?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const bodyId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      aria-describedby={children ? bodyId : undefined}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
      className="m-auto w-[min(440px,calc(100vw_-_32px))] border border-line-2 bg-panel p-0 text-fg"
    >
      {open && (
        <>
          <div className="px-4 pt-4 pb-4">
            <h2 id={titleId} className="m-0 text-[15px] leading-6 font-semibold">
              {title}
            </h2>
            {children && (
              <div id={bodyId} className="mt-1 text-[13px] leading-5 text-fg-2">
                {children}
              </div>
            )}
          </div>
          <div className="flex justify-end gap-2 border-t border-line px-4 py-3">{actions}</div>
        </>
      )}
    </dialog>
  );
}
