// The account's answers to a gap choice, and the choices still waiting to go. The account measures the filled gaps
// itself, so its figures are the ones shown once it has answered. Load only from lazy chunks (zod/mini).
import type { Gap, GapRepair } from "@trailaroo/core/recording";
import * as z from "zod/mini";
import { coord } from "../device-store";
import type { OutboxEntry } from "../outbox";

const repair = z.enum(["trail", "straight", "none"]);
const position = z.tuple([coord(180), coord(90)]);
const figure = z.nullable(z.number());
/** The parts of a changed hike (as the API answers) that a gap choice changes. */
const answerSchema = z.object({
  id: z.string(),
  gaps: z.array(z.object({ from: z.number(), to: z.number(), fromAt: position, toAt: position, repair: z.optional(repair), addedM: z.optional(z.number()) })),
  durationS: figure, movingS: figure, distanceM: figure, estimatedM: figure, gainM: figure, lossM: figure,
  climbSource: z.nullable(z.enum(["terrain", "gps"])),
});
export type HikeAnswer = z.infer<typeof answerSchema>;

/** The answer to a change of this hike. Undefined for anything else: what's shown stays as it is. */
export function hikeAnswer(body: unknown, id: string): HikeAnswer | undefined {
  const parsed = answerSchema.safeParse(body);
  return parsed.success && parsed.data.id === id ? parsed.data : undefined;
}

/** `mine` with the account's lengths, where the choice is still the one it answered. A gap it couldn't fill loses its length. */
export const withLengths = (mine: Gap[], theirs: Gap[]): Gap[] =>
  mine.map((g) => {
    const t = g.repair && theirs.find((x) => x.from === g.from && x.repair === g.repair);
    if (!t) return g;
    const { addedM: _, ...rest } = g;
    return t.addedM === undefined ? rest : { ...rest, addedM: t.addedM };
  });

/** A choice on its way to the account: the outbox key it goes under, and the gap (by its start) it fills. */
export type QueuedChoice = { key: string; from: number; repair: GapRepair };
const choiceBody = z.object({ gapRepairs: z.array(z.object({ from: z.number(), repair })) });

/** This hike's choices still waiting in the outbox for `owner`, oldest first. */
export const queuedChoices = (entries: OutboxEntry[], id: string, owner: string | undefined): QueuedChoice[] =>
  entries.flatMap((e) => {
    if (owner === undefined || e.owner !== owner || e.state !== "queued" || e.method !== "PATCH" || e.path !== `/v1/activities/${id}`) return [];
    const body = choiceBody.safeParse(e.body);
    return body.success ? body.data.gapRepairs.map((c) => ({ key: e.key, ...c })) : [];
  });

/** `gaps` with the choices still waiting shown over them, the last for each gap. `length` measures one on the phone meanwhile. */
export const withChoices = (gaps: Gap[], chosen: readonly QueuedChoice[], length: (g: Gap, repair: GapRepair) => number | undefined): Gap[] =>
  gaps.map((g) => {
    const c = chosen.findLast((x) => x.from === g.from);
    if (!c) return g;
    const { addedM: _, ...rest } = g;
    const addedM = length(g, c.repair);
    return { ...rest, repair: c.repair, ...(addedM !== undefined && { addedM }) };
  });
