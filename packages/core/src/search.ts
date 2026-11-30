/**
 * Typo-tolerant search for trails and places, run on the device (no library, no server).
 * Tiers: 4 exact name, 3 name starts with the query, 2 every query word starts a word in the name,
 * 1 every query word is a close spelling of a word (or the start of one). Thresholds are in SPEC > Models in use.
 */
import { distanceM, type Position } from "./geo";

/** Lower case, accents and apostrophes removed, everything else that isn't a letter or digit becomes one space. */
export function normalise(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Edits allowed for a query word: none under 4 letters, 1 up to 7, 2 from 8. */
const allowedEdits = (len: number) => (len < 4 ? 0 : len < 8 ? 1 : 2);

/** Optimal string alignment distance (a swap of two letters counts once), or max + 1 once it can't stay within max. */
function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev2: number[] = [];
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min((prev[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, (prev2[j - 2] ?? 0) + 1);
      row.push(v);
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    prev2 = prev;
    prev = row;
  }
  return prev[b.length] ?? max + 1;
}

/** A query word is close to a name word when it's within the allowed edits of the word or of its start. */
function close(q: string, word: string): boolean {
  const max = allowedEdits(q.length);
  if (max === 0) return false;
  if (editDistance(q, word, max) <= max) return true;
  for (let len = q.length - max; len <= q.length + max; len++) {
    if (len < word.length && len > 0 && editDistance(q, word.slice(0, len), max) <= max) return true;
  }
  return false;
}

function scoreNormalised(q: string, qWords: string[], name: string, words: string[]): 0 | 1 | 2 | 3 | 4 {
  if (!q) return 0;
  if (name === q) return 4;
  if (name.startsWith(q)) return 3;
  if (qWords.every((qw) => words.some((w) => w.startsWith(qw)))) return 2;
  if (qWords.every((qw) => words.some((w) => w.startsWith(qw) || close(qw, w)))) return 1;
  return 0;
}

/** How well a query matches a name, 0 (not at all) to 4 (exactly). Both are normalised here. */
export function matchScore(query: string, name: string): 0 | 1 | 2 | 3 | 4 {
  const q = normalise(query);
  const n = normalise(name);
  return scoreNormalised(q, q.split(" "), n, n.split(" "));
}

/** Something to search: `also` (a trail's park) matches half a tier below its own name. */
export type SearchItem<T> = { name: string; also?: string; at: Position; value: T };
export type Ranked<T> = { item: SearchItem<T>; score: number; distM: number };

type Prepared = { name: string; words: string[]; also?: { name: string; words: string[] } };
const prepared = new WeakMap<object, Prepared>();
function prepare(item: SearchItem<unknown>): Prepared {
  let p = prepared.get(item);
  if (!p) {
    const name = normalise(item.name);
    const also = item.also ? normalise(item.also) : undefined;
    p = { name, words: name.split(" "), also: also ? { name: also, words: also.split(" ") } : undefined };
    prepared.set(item, p);
  }
  return p;
}

/** Matching items, best match first, then nearest to `from`; at most `limit`. */
export function rank<T>(query: string, items: readonly SearchItem<T>[], from: Position, limit: number): Ranked<T>[] {
  const q = normalise(query);
  if (!q) return [];
  const qWords = q.split(" ");
  const out: Ranked<T>[] = [];
  for (const item of items) {
    const p = prepare(item);
    let score: number = scoreNormalised(q, qWords, p.name, p.words);
    if (p.also) score = Math.max(score, scoreNormalised(q, qWords, p.also.name, p.also.words) - 0.5);
    if (score > 0) out.push({ item, score, distM: distanceM(from, item.at) });
  }
  return out.sort((a, b) => b.score - a.score || a.distM - b.distM).slice(0, limit);
}
