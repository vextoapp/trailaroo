"use client";
import { t } from "@trailaroo/core/client";
import { type ReactNode, useEffect, useId, useRef } from "react";
import { Icon } from "@/components/icon";

type SheetProps = { open: boolean; onClose: () => void; title: string; children: ReactNode; foot?: ReactNode; /** Work is under way: the sheet can't be closed until it ends. */ busy?: boolean };

/**
 * A bottom sheet on the native modal <dialog> (docs/mockups `.sheet`): it traps focus, Escape closes it,
 * and the browser hands focus back to the control that opened it. So a button that closes it closes the dialog itself:
 * taking it off the page while open loses the focus.
 */
export function Sheet({ open, onClose, title, children, foot, busy = false }: SheetProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    // React passes a nested sheet's close event up to this one: only this dialog's own close counts.
    <dialog ref={ref} className="sheet" aria-labelledby={titleId} aria-busy={busy} onCancel={(e) => busy && e.preventDefault()} onClose={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sheet-head">
        <h2 id={titleId}>{title}</h2>
        <button type="button" className="btn btn-icon btn-quiet" aria-label={t("filters.close")} disabled={busy} onClick={() => ref.current?.close()}>
          <Icon id="i-close" />
        </button>
      </div>
      <div className="sheet-body">{children}</div>
      {foot && <div className="sheet-foot">{foot}</div>}
    </dialog>
  );
}
