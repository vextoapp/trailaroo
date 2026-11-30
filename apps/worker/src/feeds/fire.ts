import { FIRE_RATINGS, type FireRating } from "@trailaroo/core";

const decode = (s: string) =>
  s.replace(/&(amp|lt|gt|quot|apos|#39);/g, (_, e: string) => ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", "#39": "'" })[e] ?? "").trim();

export type FireDistrictBlock = { name: string; today: FireRating; tomorrow: FireRating; banToday: boolean; banTomorrow: boolean };

const tag = (block: string, name: string) => {
  const m = block.match(new RegExp(`<${name}>([^<]*)</${name}>`));
  if (!m) throw new Error(`missing <${name}>`);
  return decode(m[1] ?? "");
};

function rating(word: string): FireRating {
  const w = word.toLowerCase().replace(/\s+/g, " ");
  if (w === "no rating") return "none";
  const found = FIRE_RATINGS.find((r) => r === w);
  if (!found) throw new Error(`unknown fire rating "${word}"`);
  return found;
}

function ban(word: string): boolean {
  const w = word.toLowerCase();
  if (w === "yes") return true;
  if (w === "no") return false;
  throw new Error(`unknown fire ban value "${word}"`);
}

/** Every `<District>` block of an RFS or ESA fire danger feed. Throws when there are none (not the feed) or a value is unknown. */
export function readDistricts(xml: string): FireDistrictBlock[] {
  const blocks = [...xml.matchAll(/<District>([\s\S]*?)<\/District>/g)].map(([, b = ""]) => b);
  if (!blocks.length) throw new Error("no districts");
  return blocks.map((b) => ({
    name: tag(b, "Name"),
    today: rating(tag(b, "DangerLevelToday")),
    tomorrow: rating(tag(b, "DangerLevelTomorrow")),
    banToday: ban(tag(b, "FireBanToday")),
    banTomorrow: ban(tag(b, "FireBanTomorrow")),
  }));
}

const sydneyDate = (d: Date) => {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(d);
  const get = (t: string) => p.find((x) => x.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
};

/** The issue date and the day after, as Australia/Sydney calendar dates. */
export function twoDays(issued: Date): [string, string] {
  const today = sydneyDate(issued);
  return [today, new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)];
}

export function toEntry<D extends string>(b: FireDistrictBlock, district: D, source: "rfs" | "esa", dates: [string, string]) {
  return {
    district,
    source,
    days: [
      { date: dates[0], rating: b.today, totalFireBan: b.banToday },
      { date: dates[1], rating: b.tomorrow, totalFireBan: b.banTomorrow },
    ],
  };
}
