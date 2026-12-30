import { ot } from "@trailaroo/core/offline-i18n";
import { Sheet } from "@/components/explore/sheet";
import { type Entry, worksOffline } from "@/lib/downloads/index-store";

/**
 * Whether deleting this download asks first: only with no signal, and only for one that works offline, because out there
 * it can't be fetched again. For when it's tapped: the browser knows signal has gone a moment before the page is told.
 */
export const asksFirst = (entry: Entry): boolean => !navigator.onLine && worksOffline(entry);

/**
 * Stops the second tap of a double tap from pressing what was under the question. It only looks at the next click, then
 * it's gone: a separate tap is the first of its own (`detail` 1, or 0 from a keyboard), so it's let through.
 */
export const dropSecondTap = () =>
  window.addEventListener("click", (next) => {
    if (next.detail <= 1) return;
    next.preventDefault();
    next.stopPropagation();
  }, { capture: true, once: true });

/** Asks before one download is deleted ("delete-one" in docs/mockups/saved.html). Rendered while it's asking, and taken away if the download goes. */
export function DeleteQuestion({ name, onDelete, onClose }: { name: string; onDelete: () => void; onClose: () => void }) {
  return (
    <Sheet open onClose={onClose} title={ot("dl.deleteTitle", { name })}>
      <p>{ot("dl.deleteBody")}</p>
      <div className="actions">
        <button type="button" className="btn" onClick={(e) => e.currentTarget.closest("dialog")?.close()}>{ot("dl.deleteKeep")}</button>
        <button
          type="button"
          className="btn btn-danger"
          onClick={(e) => {
            if (e.detail > 1) return; // the second tap of a double tap: the first one opened this, or has already deleted
            e.currentTarget.closest("dialog")?.close();
            dropSecondTap();
            onDelete();
          }}
        >
          {ot("dl.delete")}
        </button>
      </div>
    </Sheet>
  );
}
