"use client";
import { useEffect } from "react";
import { keepDownloads } from "@/lib/downloads/keep-downloads";

/** Looks after the phone's downloads on whatever page this is. Nothing loads when there are none. */
export function DownloadsKeeper() {
  useEffect(() => keepDownloads(), []);
  return null;
}
