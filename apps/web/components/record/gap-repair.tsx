"use client";
import type { ApiActivityDetail } from "@trailaroo/core/api";
import { distanceM, formatDistance } from "@trailaroo/core/client";
import type { FollowTrail } from "@trailaroo/core/navigation";
import { rt } from "@trailaroo/core/record-i18n";
import { GAP_MS, type Gap, type GapRepair } from "@trailaroo/core/recording";
import { useEffect, useId, useMemo, useState } from "react";
import { v7 as uuidv7 } from "uuid";
import { Icon } from "@/components/icon";
import { signedInAccount } from "@/lib/account";
import { outbox } from "@/lib/outbox";
import type { Recording } from "@/lib/recorder/db";
import { loadFollowTrail } from "@/lib/recorder/follow-trail";
import { durationText, timeText } from "@/lib/recorder/format";
import { type HikeAnswer, hikeAnswer, type QueuedChoice, withChoices } from "@/lib/recorder/gap-answers";
import { recorder, uploader } from "@/lib/recorder/recorder";
import { repairAlong } from "@/lib/recorder/track-lines";

export type RepairChoice = { repair: GapRepair; addedM?: number };

/** What each way of filling a gap adds. `trail` is undefined when it can't be followed along the trail. */
function useRepairs(gap: Gap, trail?: FollowTrail) {
  const { fromAt, toAt } = gap;
  return useMemo(() => ({ trail: trail && repairAlong(trail)({ fromAt, toAt })?.addedM, straight: distanceM(fromAt, toAt) }), [fromAt, toAt, trail]);
}

/** Moved this far while nothing was recorded: worth asking about, however short the time. */
const ASK_M = 50;
/** The gap to ask about while recording: the last one, once it has ended, if it matters and nobody has chosen yet. */
export function gapToAsk(gaps: Gap[]): Gap | undefined {
  const g = gaps.at(-1);
  if (!g || g.repair || (g.fromAt[0] === g.toAt[0] && g.fromAt[1] === g.toAt[1])) return undefined;
  return g.to - g.from >= GAP_MS || distanceM(g.fromAt, g.toAt) >= ASK_M ? g : undefined;
}

const gapTitle = (gap: Gap) => rt("record.gap.title", { duration: durationText((gap.to - gap.from) / 1000) });
const gapBody = (gap: Gap) => rt("record.gap.body", { from: timeText(gap.from), to: timeText(gap.to) });

/** Reads the gap out. Always mounted: a status that appears with its words already in it often isn't read. */
export const GapStatus = ({ gap }: { gap?: Gap }) => <p className="visually-hidden" role="status">{gap && `${gapTitle(gap)}. ${gapBody(gap)}`}</p>;

/** Back in the app after time away: "4 min not recorded", and how to fill it (docs/mockups/record.html, "Gap"). */
export function GapNotice({ gap, trail, onChoose }: { gap: Gap; trail?: FollowTrail; onChoose: (c: RepairChoice) => void }) {
  const adds = useRepairs(gap, trail);
  return (
    <div className="notice loud" data-severity="warning">
      <Icon id="i-cloud-off" />
      <div>
        <h2>{gapTitle(gap)}</h2>
        <p>{gapBody(gap)}</p>
      </div>
      <div className="actions">
        {adds.trail !== undefined && (
          <button type="button" className="btn btn-primary" onClick={() => onChoose({ repair: "trail", addedM: adds.trail })}>{rt("gap.trail", { distance: formatDistance(adds.trail) })}</button>
        )}
        <button type="button" className="btn" onClick={() => onChoose({ repair: "straight", addedM: adds.straight })}>{rt("gap.straight", { distance: formatDistance(adds.straight) })}</button>
        <button type="button" className="btn btn-quiet" onClick={() => onChoose({ repair: "none" })}>{rt("gap.none")}</button>
      </div>
      <p className="src">{rt("record.gap.note")}</p>
    </div>
  );
}

/**
 * A finished hike's gaps and how to change them. On the phone the recording is changed and sent again; a hike only in
 * the account is changed through the outbox, one choice at a time, and shown changed once it's saved there. Once the
 * account answers, its gaps and stats (`answer`) are shown, with any choice still waiting over them.
 */
export function useGapRepair(source: { kind: "local"; recording: Recording } | { kind: "server"; activity: ApiActivityDetail; queued: QueuedChoice[] }) {
  const stored = source.kind === "local" ? source.recording.gaps : source.activity.gaps;
  const id = source.kind === "local" ? source.recording.id : source.activity.id;
  const [chosen, setChosen] = useState(source.kind === "server" ? source.queued : []);
  const [answer, setAnswer] = useState<HikeAnswer>();
  const [failed, setFailed] = useState(false);
  // The phone's copy carries the trail it followed; the account's names it.
  const [loaded, setLoaded] = useState<FollowTrail>();
  const slug = source.kind === "server" && stored.length > 0 ? source.activity.trail?.slug : undefined;
  useEffect(() => {
    if (!slug) return;
    let live = true;
    void loadFollowTrail(slug).then((t) => live && setLoaded(t));
    return () => {
      live = false;
    };
  }, [slug]);
  const server = source.kind === "server";
  useEffect(() => {
    if (!server) return;
    return outbox().subscribe((e) => {
      if (e.type === "sent") {
        const a = hikeAnswer(e.body, id);
        if (!a) return;
        setAnswer(a);
        // Writes go in order, so the answer covers this choice and those before it.
        setChosen((list) => list.slice(list.findLastIndex((c) => c.key === e.key) + 1));
      } else if (e.type === "failed" || e.type === "expired") {
        setChosen((list) => {
          const left = list.filter((c) => c.key !== e.key);
          if (left.length < list.length) setFailed(true);
          return left;
        });
      }
    });
  }, [server, id]);
  const along = useMemo(() => loaded && repairAlong(loaded), [loaded]);
  const gaps = useMemo(() => withChoices(answer?.gaps ?? stored, chosen, (g, r) => (r === "trail" ? along?.(g)?.addedM : r === "straight" ? distanceM(g.fromAt, g.toAt) : undefined)), [answer, stored, chosen, along]);

  const choose = async (from: number, choice: RepairChoice) => {
    setFailed(false);
    try {
      if (source.kind === "local") {
        await uploader().edited(await recorder().repairGap(id, from, choice));
        return;
      }
      const owner = await signedInAccount();
      if (!owner) throw new Error("can't tell whose hike this is");
      const key = uuidv7();
      // Shown as chosen only once it's saved on the phone, or a reload in between would lose it. The account can't
      // have answered yet: sending starts after the save.
      await outbox().enqueue({ method: "PATCH", path: `/v1/activities/${id}`, body: { gapRepairs: [{ from, repair: choice.repair }] }, key, owner });
      setChosen((list) => [...list, { key, from, repair: choice.repair }]);
    } catch (e) {
      console.error(e);
      setFailed(true);
    }
  };
  return { gaps, trail: source.kind === "local" ? source.recording.trail : loaded, choose, failed, answer };
}

/** The same choice on the hike summary, as chips under each gap (docs/mockups/summary.html). It can be changed at any time. */
export function GapRepairChips({ gap, n, trail, onChoose }: { gap: Gap; n: number; trail?: FollowTrail; onChoose: (c: RepairChoice) => void }) {
  const adds = useRepairs(gap, trail);
  const why = useId();
  const chosen = gap.repair ?? "none";
  const chip = (repair: GapRepair, label: string, addedM?: number, disabled = false) => (
    <button type="button" className="chip" aria-pressed={chosen === repair} disabled={disabled} onClick={() => onChoose({ repair, addedM })}>{label}</button>
  );
  const noTrail = trail !== undefined && adds.trail === undefined;
  return (
    <>
      {/* biome-ignore lint/a11y/useSemanticElements: a row of toggle chips, as in the mock-up, not a form's fieldset */}
      <div className="chips wrap" role="group" aria-label={rt("gap.choose", { n })} aria-describedby={noTrail ? why : undefined}>
        {trail && chip("trail", adds.trail === undefined ? rt("gap.trail.off") : rt("gap.trail", { distance: formatDistance(adds.trail) }), adds.trail, noTrail)}
        {chip("straight", rt("gap.straight", { distance: formatDistance(adds.straight) }), adds.straight)}
        {chip("none", rt("gap.none"))}
      </div>
      {noTrail && <p className="meta" id={why}>{rt("gap.noTrail")}</p>}
    </>
  );
}
