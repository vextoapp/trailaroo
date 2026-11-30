import type { TrailTag } from "@trailaroo/core";
import { tt } from "@trailaroo/core/trail-i18n";
import { evidenceText, untaggedNote } from "@trailaroo/core/trail-text";

/** "What it's like": each tag with where it came from, and which of dogs, kids and wheelchair access aren't tagged. */
export function Tags({ tags, lengthM }: { tags: TrailTag[]; lengthM: number }) {
  const note = untaggedNote(tags);
  return (
    <section className="section" aria-labelledby="tags-h">
      <h2 id="tags-h">{tt("trail.like")}</h2>
      <ul className="tags-src">
        {tags.map((tag) => (
          <li key={tag.tag}><span className="tag">{tt(`trail.tag.${tag.tag}`)}</span><span className="meta num">{evidenceText(tag, lengthM)}</span></li>
        ))}
      </ul>
      {note && <p className="meta" style={{ marginTop: "var(--space-3)" }}>{note}</p>}
    </section>
  );
}
