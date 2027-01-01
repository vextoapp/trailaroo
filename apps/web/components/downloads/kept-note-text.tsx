"use client";
import { APP_NAME, DEFAULT_LOCALE } from "@trailaroo/core/client";
import { ot } from "@trailaroo/core/offline-i18n";
import { useEffect, useState } from "react";
import { Icon } from "@/components/icon";
import { WithAppName } from "./app-name";
import { heldFor, useHeld, useOnline } from "./use-held";

/** What the service worker wrote on the page it kept (lib/sw-trail-page.ts), if this is that page and not one opened from it. */
function keptPage(slug: string): { at: number; notFound: boolean } | undefined {
  const { savedAt, unlisted } = document.documentElement.dataset;
  const [loaded] = performance.getEntriesByType("navigation");
  if (savedAt === undefined || (loaded && new URL(loaded.name).pathname !== `/trails/${slug}`)) return undefined;
  return { at: Number(savedAt), notFound: unlisted !== undefined };
}

const dayOf = (at: number): string => {
  const sameYear = new Date(at).getFullYear() === new Date().getFullYear();
  return new Intl.DateTimeFormat(DEFAULT_LOCALE, { day: "numeric", month: "long", year: sameYear ? undefined : "numeric" }).format(at);
};

export default function KeptNoteText({ slug }: { slug: string }) {
  const [kept] = useState(() => keptPage(slug));
  const online = useOnline();
  const unlisted = useHeld(slug)?.unlisted;

  useEffect(() => {
    const held = heldFor(slug);
    if (!held) return;
    let left = false;
    const follow = async () => {
      if (kept ? kept.notFound : held.slug !== slug) {
        const { settleMissing } = await import("@/lib/downloads/upkeep");
        // The kept page's own address wasn't found. Its download may have been moved since.
        const found = await settleMissing(kept ? slug : held.slug);
        if (!left && kept && typeof found === "object") location.replace(`/trails/${found.movedTo}`);
      } else if (!kept && held.unlisted) {
        // The trail is listed again: a new copy takes the mark away.
        const { downloads } = await import("@/lib/downloads/downloader");
        const row = (await downloads.read()).find((d) => d.osmId === held.osmId);
        if (row) await downloads.run(row, { map: false });
      }
    };
    follow().catch((error) => console.error("downloads", error));
    return () => {
      left = true;
    };
  }, [slug, kept]);

  // The marks are about the page that was opened. One opened later, without loading a new page, has its own words.
  useEffect(() => () => {
    delete document.documentElement.dataset.savedAt;
    delete document.documentElement.dataset.unlisted;
  }, []);

  if (!kept) return null;
  const words = unlisted ? "kept.unlisted" : online ? "kept.saved" : "kept.offline";
  return (
    <div className="notice kept-note" data-severity="unknown" role="note">
      <Icon id={words === "kept.offline" ? "i-cloud-off" : "i-info"} />
      <div><WithAppName words={ot(words, { app: APP_NAME, date: dayOf(kept.at) })} /></div>
    </div>
  );
}
