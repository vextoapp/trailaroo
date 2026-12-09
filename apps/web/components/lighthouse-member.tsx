"use client";
import { useEffect } from "react";
import { identifyMember } from "@/lib/lighthouse";
import { isSignedIn } from "@/lib/signed-in";

/** On each page load, counts a signed-in person as a member in Lighthouse (lib/lighthouse.ts). Renders nothing. */
export function LighthouseMember() {
  useEffect(() => void identifyMember(isSignedIn()), []);
  return null;
}
