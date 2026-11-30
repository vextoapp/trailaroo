"use client";
import { useEffect } from "react";
import { addViewed } from "@/lib/recent";

/** Adds this trail to "Last viewed" in Explore's search, on this device only. */
export function RememberViewed({ slug, name, park }: { slug: string; name: string; park?: string }) {
  useEffect(() => addViewed({ slug, name, park, at: Date.now() }), [slug, name, park]);
  return null;
}
