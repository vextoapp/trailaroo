"use client";
import { t } from "@trailaroo/core/client";
import { useSyncExternalStore } from "react";
import { Icon } from "@/components/icon";
import { subscribe, worksOffline } from "@/lib/downloads/index-store";
import { heldFor } from "./use-held";

/** On the card of a trail whose whole copy is on this phone (docs/mockups/explore.html). */
export function OfflineMark({ slug }: { slug: string }) {
  const works = useSyncExternalStore(subscribe, () => worksOffline(heldFor(slug)), () => false);
  return works && <p className="offline-badge"><Icon id="i-check" small />{t("dl.ready")}</p>;
}
