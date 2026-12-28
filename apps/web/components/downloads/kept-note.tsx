"use client";
import { hasDownloads } from "@/lib/downloads/index-store";
import { useLazy } from "@/lib/use-lazy";

const load = () => import("./kept-note-text");
const wanted = () => document.documentElement.dataset.savedAt !== undefined || hasDownloads();

/** Says when this page is the copy kept on the phone, and follows a downloaded trail that was renamed or removed. */
export function KeptNote({ slug }: { slug: string }) {
  const Text = useLazy(load, wanted);
  return Text && Text !== "none" ? <Text key={slug} slug={slug} /> : null;
}
