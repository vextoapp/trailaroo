"use client";
import { useEffect, useState } from "react";
import { browserLocation } from "@/lib/location";

/** Test-only (Task 3): shows the time of every fix the page has received. Removed in Task 5. */
export function FixProbe() {
  const [times, setTimes] = useState<number[]>([]);
  useEffect(() => browserLocation.watch((f) => setTimes((t) => [...t, f.t]), () => {}), []);
  return <output data-testid="fix">{JSON.stringify(times)}</output>;
}
