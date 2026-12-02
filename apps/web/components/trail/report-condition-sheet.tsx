"use client";
import { CONDITION_TYPES, WATER_TYPES } from "@trailaroo/core/community-conditions";
import { ct } from "@trailaroo/core/community-i18n";
import { type FormEvent, useState } from "react";
import { Sheet } from "@/components/explore/sheet";
import { Icon } from "@/components/icon";
import { sendAndWait } from "@/lib/send";
import { waterPlace } from "./condition-item";
import type { WaterPoint } from "./conditions";

type Props = { slug: string; trailName: string; waterPoints: WaterPoint[]; onClose: () => void; onPosted: () => void };
type Key = Parameters<typeof ct>[0];

/** Report conditions or water (docs/mockups/report.html): one tap is enough. */
export default function ReportConditionSheet({ slug, trailName, waterPoints, onClose, onPosted }: Props) {
  const [kind, setKind] = useState<"condition" | "water">("condition");
  const [type, setType] = useState<string>();
  const [poi, setPoi] = useState(waterPoints[0]?.osm);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Key>();
  const types: readonly string[] = kind === "water" ? WATER_TYPES : CONDITION_TYPES;

  const post = async (e: FormEvent) => {
    e.preventDefault();
    if (!type) return setError(kind === "water" ? "cond.pickWater" : "cond.pickType");
    setBusy(true);
    setError(undefined);
    const res = await sendAndWait({ method: "POST", path: `/v1/trails/${slug}/conditions`, body: { type, note: note.trim() || undefined, waterPoi: kind === "water" ? poi : undefined } });
    setBusy(false);
    if (res !== "queued" && !res.ok) return setError(res.error === "too_many_requests" ? "status.failed.too_many_requests" : "status.failed.generic");
    onPosted();
  };

  return (
    <Sheet
      open
      onClose={onClose}
      title={ct("cond.sheetTitle", { trail: trailName })}
      foot={
        <button type="submit" form="report-condition" className="btn btn-primary" disabled={busy}>
          {busy ? ct("cond.posting") : ct("cond.post")}
        </button>
      }
    >
      <form id="report-condition" onSubmit={post} style={{ display: "grid", gap: "var(--space-4)" }}>
        {waterPoints.length > 0 && (
          // biome-ignore lint/a11y/useSemanticElements: a fieldset would need a visible legend; the toggle is labelled
          <div className="segmented" role="group" aria-label={ct("cond.kind")}>
            {(["condition", "water"] as const).map((k) => (
              <button
                key={k}
                type="button"
                aria-pressed={kind === k}
                onClick={() => {
                  setKind(k);
                  setType(undefined);
                }}
              >
                {ct(k === "water" ? "cond.kindWater" : "cond.kindTrail")}
              </button>
            ))}
          </div>
        )}
        {kind === "water" && (
          <label className="field">
            <span>{ct("cond.waterPoint")}</span>
            <select name="waterPoi" value={poi} onChange={(e) => setPoi(e.target.value)}>
              {waterPoints.map((p) => (
                <option key={p.osm} value={p.osm}>{waterPlace(p.osm, waterPoints)}</option>
              ))}
            </select>
          </label>
        )}
        <fieldset className="field">
          <legend>{ct(kind === "water" ? "cond.waterGroup" : "cond.typeGroup")}</legend>
          <div className="tap-grid">
            {types.map((t) => (
              <button key={t} type="button" className="chip" aria-pressed={type === t} onClick={() => setType(t)}>
                {ct(`cond.type.${t}` as Key)}
              </button>
            ))}
          </div>
        </fieldset>
        <label className="field">
          <span>{ct("cond.note")} <span className="meta">{ct("write.optional")}</span></span>
          <input type="text" name="note" maxLength={280} autoComplete="off" value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        <p className="hint meta">{ct(kind === "water" ? "cond.waterHint" : "cond.hint")}</p>
        {error && (
          <p className="status-line" data-state="removed" role="alert">
            <Icon id="i-alert" small />
            {ct(error)}
          </p>
        )}
      </form>
    </Sheet>
  );
}
