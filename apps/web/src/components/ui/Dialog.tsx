import { useEffect, useId, useRef, type ReactNode } from "react";

/**
 * A modal on the native <dialog>, which traps focus, closes on Escape and restores focus to the
 * opener. Escape and backdrop clicks call `onClose` unless `busy` is set.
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
      className="m-auto w-[min(440px,calc(100vw_-_32px))] rounded-card border border-line bg-surface p-0 text-ink shadow-[0_20px_50px_-20px_rgb(27_31_26/0.35)]"
    >
      {open && (
        <div className="p-5">
          <h2 id={titleId} className="m-0 text-[16px] font-semibold">
            {title}
          </h2>
          {children && (
            <div id={bodyId} className="mt-2 text-[13.5px] text-muted">
              {children}
            </div>
          )}
          <div className="mt-5 flex justify-end gap-2">{actions}</div>
        </div>
      )}
    </dialog>
  );
}
