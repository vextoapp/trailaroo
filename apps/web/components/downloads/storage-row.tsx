"use client";
import { ct } from "@trailaroo/core/community-i18n";
import { ot } from "@trailaroo/core/offline-i18n";
import Link from "next/link";
import { useState } from "react";
import { Icon } from "@/components/icon";
import { canDownload } from "@/lib/downloads/index-store";
import { trailCount } from "@/lib/list-text";
import { sizeOf } from "./download-state";
import { type OnPhone, useOnPhone } from "./use-on-phone";

function wordsFor({ items, damaged = 0, trouble, room }: OnPhone, able: boolean): string {
  const count = (items?.length ?? 0) + damaged;
  if (!able && count === 0) return ot("dl.cannot");
  if (!items) return trouble === "slow" ? ct("saved.downloadsSlow") : trouble ? ot(`dl.${trouble}`) : ct("saved.downloadsLoading");
  if (count === 0) return ot("dl.noneYet");
  if (!room) return ct("saved.downloadsLoading");
  if (room.bytes === undefined) return trailCount(count);
  const size = sizeOf(room.bytes);
  return count === 1 ? ot("dl.storageOne", { size }) : ot("dl.storageMany", { size, count });
}

/** On You: what the downloads take up on this phone, and the way to them (docs/mockups/profile.html). */
export default function StorageRow() {
  const [able] = useState(canDownload);
  return (
    <Link className="row" href="/saved#downloads" prefetch={false}>
      <span className="grow"><strong>{ot("dl.storage")}</strong><span className="meta">{wordsFor(useOnPhone(), able)}</span></span>
      <Icon id="i-chevron" />
    </Link>
  );
}
