"use client";
import { ct } from "@trailaroo/core/community-i18n";
import { ot } from "@trailaroo/core/offline-i18n";
import Link from "next/link";
import { Icon } from "@/components/icon";
import { trailCount } from "@/lib/list-text";
import { sizeOf } from "./download-state";
import { type OnPhone, useOnPhone } from "./use-on-phone";

function wordsFor({ items, trouble, room }: OnPhone): string {
  if (!items) return trouble ? ot(`dl.${trouble}`) : ct("saved.downloadsLoading");
  if (items.length === 0) return ot("dl.noneYet");
  if (!room) return ct("saved.downloadsLoading");
  if (room.bytes === undefined) return trailCount(items.length);
  const size = sizeOf(room.bytes);
  return items.length === 1 ? ot("dl.storageOne", { size }) : ot("dl.storageMany", { size, count: items.length });
}

/** On You: what the downloads take up on this phone, and the way to them (docs/mockups/profile.html). */
export default function StorageRow() {
  return (
    <Link className="row" href="/saved#downloads" prefetch={false}>
      <span className="grow"><strong>{ot("dl.storage")}</strong><span className="meta">{wordsFor(useOnPhone())}</span></span>
      <Icon id="i-chevron" />
    </Link>
  );
}
