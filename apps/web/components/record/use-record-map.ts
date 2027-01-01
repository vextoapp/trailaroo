import { useMapCode } from "@/lib/use-map-code";

const load = () => import("./record-map");

/** The live map's code, and why there's no map if there isn't one. Recording never waits for it. */
export const useRecordMap = (wanted = true) => useMapCode(load, wanted);
