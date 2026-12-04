"use client";
import type { chipsWithData } from "@trailaroo/core/client";
import { type Filters, type MessageKey, MIN_RATINGS, NO_FILTERS, TIMES, t, WITHIN_KM } from "@trailaroo/core/client";
import type { ClosuresMessages } from "@trailaroo/core/trail-i18n";
import { type ReactNode, useId } from "react";
import { Sheet } from "./sheet";

type Props = {
  open: boolean;
  onClose: () => void;
  filters: Filters;
  setFilters: (f: Filters) => void;
  chips: ReturnType<typeof chipsWithData>;
  count: number;
  place: string;
  closures: ClosuresMessages;
  /**
   * Closures are loaded and NSW NPWS is up to date. Otherwise the chip can't be turned on (so it never seems to hide
   * what it can't), but one already on stays pressed and operable, so it can be turned off; the note and the line above
   * the list say it isn't hiding anything yet.
   */
  canHideClosed: boolean;
};

function Group({ title, children, note, noteId }: { title: string; children: ReactNode; note?: string; noteId?: string }) {
  return (
    <div className="filter-group">
      <h3>{title}</h3>
      {/* biome-ignore lint/a11y/useSemanticElements: a fieldset would need a legend; the chips are labelled */}
      <div className="chips wrap" role="group" aria-label={title}>{children}</div>
      {note && <p className="meta" id={noteId}>{note}</p>}
    </div>
  );
}

const Chip = ({ on, label, toggle, disabled, describedBy }: { on: boolean; label: string; toggle: () => void; disabled?: boolean; describedBy?: string }) => (
  <button type="button" className="chip" aria-pressed={on} onClick={toggle} disabled={disabled} aria-describedby={describedBy}>{label}</button>
);

const flip = <T,>(list: T[], v: T): T[] => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

/** Every filter beyond the inline rows (docs/mockups/explore.html #filters-sheet). Loaded on first open. */
export default function FiltersSheet({ open, onClose, filters: f, setFilters, chips, count, place, closures, canHideClosed }: Props) {
  const set = (patch: Partial<Filters>) => setFilters({ ...f, ...patch });
  const closuresNote = useId();
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={t("filters.title")}
      foot={
        <>
          <button type="button" className="btn" onClick={() => setFilters({ ...NO_FILTERS, fam: f.fam, diff: f.diff, len: f.len, climb: f.climb })}>
            {t("filters.clear")}
          </button>
          <button type="button" className="btn btn-primary" onClick={onClose}>
            {count === 1 ? t("filters.showOne") : t("filters.show", { count })}
          </button>
        </>
      }
    >
      <Group title={t("filters.time")}>
        {(Object.keys(TIMES) as (keyof typeof TIMES)[]).map((k) => (
          <Chip key={k} on={f.time === k} label={t(`time.${k}`)} toggle={() => set({ time: f.time === k ? undefined : k })} />
        ))}
      </Group>
      <Group title={t("filters.route")}>
        {(["loop", "one-way"] as const).map((k) => (
          <Chip key={k} on={f.route === k} label={t(`route.${k}`)} toggle={() => set({ route: f.route === k ? undefined : k })} />
        ))}
      </Group>
      {chips.feat.length > 0 && (
        <Group title={t("filters.features")}>
          {chips.feat.map((k) => <Chip key={k} on={f.feat.includes(k)} label={t(`feat.${k}`)} toggle={() => set({ feat: flip(f.feat, k) })} />)}
        </Group>
      )}
      {chips.suit.length > 0 && (
        <Group title={t("filters.suit")} note={t("filters.suitNote")}>
          {chips.suit.map((k) => <Chip key={k} on={f.suit.includes(k)} label={t(`suit.${k}`)} toggle={() => set({ suit: flip(f.suit, k) })} />)}
        </Group>
      )}
      {chips.surf.length > 0 && (
        <Group title={t("filters.surface")}>
          {chips.surf.map((k) => <Chip key={k} on={f.surf.includes(k)} label={t(`surf.${k}`)} toggle={() => set({ surf: flip(f.surf, k) })} />)}
        </Group>
      )}
      {/* The note says why the chip may be disabled, so the chip points to it. */}
      <Group title={closures["closures.group"]} note={closures[canHideClosed ? "closures.note" : "closures.needs"]} noteId={closuresNote}>
        <Chip on={f.hideClosed} label={closures["closures.hide"]} toggle={() => set({ hideClosed: !f.hideClosed })} disabled={!canHideClosed && !f.hideClosed} describedBy={closuresNote} />
      </Group>
      {chips.rated && (
        <Group title={t("filters.rating")} note={t("filters.ratingNote")}>
          {MIN_RATINGS.map((k) => (
            <Chip key={k} on={f.rating === k} label={t("filters.ratingAtLeast", { rating: k })} toggle={() => set({ rating: f.rating === k ? undefined : k })} />
          ))}
        </Group>
      )}
      <Group title={t("filters.within", { place })}>
        {WITHIN_KM.map((k) => (
          <Chip key={k} on={f.within === k} label={t(`within.${k}` as MessageKey)} toggle={() => set({ within: f.within === k ? undefined : k })} />
        ))}
      </Group>
    </Sheet>
  );
}
