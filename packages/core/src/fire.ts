import { z } from "zod";
import { inMultiPolygon, type Position } from "./geo";

/**
 * Fire weather districts as the NSW RFS fire danger feed (rfs.nsw.gov.au/feeds/fdrToban.xml, CC BY 3.0 AU)
 * defines them: each one is a list of councils. Snapshot of 29 Nov 2026; `pnpm data:trails` checks it against
 * the live feed. "ACT" is the whole territory, rated by the ACT Emergency Services Agency.
 * The conditions worker (M2 plan 5) matches ratings to trails on these exact names.
 */
/** District names, exactly as the feed writes them. Kept apart from the council lists so the app's bundle needs only these. */
export const FIRE_DISTRICTS = [
  "Far North Coast",
  "North Coast",
  "Greater Hunter",
  "Greater Sydney Region",
  "Illawarra/Shoalhaven",
  "Far South Coast",
  "Monaro Alpine",
  "ACT",
  "Southern Ranges",
  "Central Ranges",
  "New England",
  "Northern Slopes",
  "North Western",
  "Upper Central West Plains",
  "Lower Central West Plains",
  "Southern Slopes",
  "Eastern Riverina",
  "Southern Riverina",
  "Northern Riverina",
  "South Western",
  "Far Western",
] as const;
export type FireDistrict = (typeof FIRE_DISTRICTS)[number];

/** Councils in each district (pipeline only). */
export const FIRE_DISTRICT_COUNCILS: Record<FireDistrict, readonly string[]> = {
  "Far North Coast": ["Ballina", "Byron", "Clarence Valley", "Kyogle", "Lismore", "Richmond Valley", "Tweed"],
  "North Coast": ["Bellingen", "Coffs Harbour", "Port Macquarie-Hastings", "Kempsey", "Nambucca", "Mid-Coast"],
  "Greater Hunter": ["Cessnock", "Dungog", "Lake Macquarie", "Maitland", "Muswellbrook", "Newcastle", "Port Stephens", "Singleton", "Upper Hunter"],
  "Greater Sydney Region": ["The Hills", "Blacktown", "Blue Mountains", "Burwood", "Camden", "Campbelltown", "Canada Bay", "Fairfield", "Hawkesbury", "Hornsby", "Hunters Hill", "Kogarah", "Ku-ring-gai", "Lane Cove", "Liverpool", "Mosman", "North Sydney", "Parramatta", "Penrith", "Randwick", "Ryde", "Strathfield", "Sutherland", "Sydney", "Waverley", "Willoughby", "Woollahra", "Bayside", "Canterbury-Bankstown", "Central Coast", "Cumberland", "Georges River", "Inner West", "Northern Beaches"],
  "Illawarra/Shoalhaven": ["Kiama", "Shellharbour", "Shoalhaven", "Wingecarribee", "Wollondilly", "Wollongong"],
  "Far South Coast": ["Bega Valley", "Eurobodalla"],
  "Monaro Alpine": ["Snowy Monaro"],
  "ACT": [],
  "Southern Ranges": ["Goulburn Mulwaree", "Upper Lachlan", "Yass Valley", "Queanbeyan-Palerang"],
  "Central Ranges": ["Bathurst", "Blayney", "Cabonne", "Cowra", "Lithgow", "Mid-Western", "Oberon", "Orange"],
  "New England": ["Glen Innes Severn", "Tenterfield", "Uralla", "Walcha", "Armidale"],
  "Northern Slopes": ["Gunnedah", "Gwydir", "Inverell", "Liverpool Plains", "Tamworth"],
  "North Western": ["Moree Plains", "Narrabri", "Walgett", "Warrumbungle"],
  "Upper Central West Plains": ["Bogan", "Coonamble", "Gilgandra", "Warren"],
  "Lower Central West Plains": ["Bland", "Forbes", "Lachlan", "Narromine", "Parkes", "Temora", "Weddin", "Dubbo"],
  "Southern Slopes": ["Cootamundra-Gundagai", "Hilltops", "Snowy Valleys"],
  "Eastern Riverina": ["Albury", "Coolamon", "Greater Hume", "Junee", "Lockhart", "Wagga Wagga"],
  "Southern Riverina": ["Berrigan", "Edward River", "Federation", "Murray River", "Southern parts of Murrumbidgee"],
  "Northern Riverina": ["Carrathool", "Griffith", "Hay", "Leeton", "Narrandera", "Northern parts of Murrumbidgee"],
  "South Western": ["Balranald", "Wentworth"],
  "Far Western": ["Bourke", "Brewarrina", "Broken Hill", "Central Darling", "Cobar"],
};

/** OSM council names whose short form differs from the feed's, or that the feed splits or leaves out. */
const ALIASES: Record<string, readonly FireDistrict[]> = {
  "Nambucca Valley": ["North Coast"],
  // The feed lists "Northern parts of" and "Southern parts of" Murrumbidgee; we can't tell which, so both.
  Murrumbidgee: ["Northern Riverina", "Southern Riverina"],
  "Unincorporated Far West Area": ["Far Western"],
};

let byCouncil: Map<string, FireDistrict> | undefined;
const councilDistrict = (council: string) => {
  byCouncil ??= new Map(FIRE_DISTRICTS.flatMap((d) => FIRE_DISTRICT_COUNCILS[d].map((c) => [c, d] as const)));
  return byCouncil.get(council);
};

/** "The Council of the Shire of Hornsby" → "Hornsby", "Blue Mountains City Council" → "Blue Mountains". */
export function councilKey(osmName: string): string {
  return osmName
    .trim()
    .replace(/^(The )?Council of the (City|Municipality|Shire) of /, "")
    .replace(/^City of /, "")
    .replace(/ (City|Shire|Regional|Municipal)? ?Council$/, "")
    .replace(/ Shire$/, "")
    .trim();
}

/** The fire weather districts an OSM council (admin_level=6) belongs to; empty outside NSW. */
export function districtsForCouncil(osmName: string): FireDistrict[] {
  const key = councilKey(osmName);
  const alias = Object.hasOwn(ALIASES, osmName) ? ALIASES[osmName] : Object.hasOwn(ALIASES, key) ? ALIASES[key] : undefined;
  if (alias) return [...alias];
  const d = councilDistrict(key);
  return d ? [d] : [];
}

const feedSchema = z.record(z.string().min(1), z.array(z.string().min(1)));
const decode = (s: string) =>
  s.replace(/&(amp|lt|gt|quot|apos|#39);/g, (_, e: string) => ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", "#39": "'" })[e] ?? "").trim();

/** Districts and their councils from the RFS fdrToban.xml feed; undefined if the text holds no districts (not the feed). */
export function parseFireFeed(xml: string): Record<string, string[]> | undefined {
  const tag = (block: string, name: string) => decode(block.match(new RegExp(`<${name}>([^<]*)</${name}>`))?.[1] ?? "");
  const blocks = [...xml.matchAll(/<District>([\s\S]*?)<\/District>/g)].map(([, block = ""]) => block);
  if (!blocks.length) return undefined;
  return feedSchema.parse(Object.fromEntries(blocks.map((b) => [tag(b, "Name"), tag(b, "Councils").split(";").map(decode).filter(Boolean)])));
}

/** Same districts with the same councils, whatever the order. */
export function sameDistricts(a: Readonly<Record<string, readonly string[]>>, b: Readonly<Record<string, readonly string[]>>): boolean {
  const norm = (r: Readonly<Record<string, readonly string[]>>) => JSON.stringify(Object.keys(r).sort().map((k) => [k, [...(r[k] ?? [])].sort()]));
  return norm(a) === norm(b);
}

/** Every district any of the sample points falls in, sorted. A trail crossing a border gets both. */
export function districtsFor<T extends string>(samples: Position[], districts: { name: T; polygons: Position[][][] }[]): T[] {
  const found = new Set<T>();
  for (const d of districts) if (samples.some((p) => inMultiPolygon(p, d.polygons))) found.add(d.name);
  return [...found].sort();
}
