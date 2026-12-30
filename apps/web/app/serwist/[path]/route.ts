import { spawnSync } from "node:child_process";
import { createSerwistRoute } from "@serwist/turbopack";
import { TILES_URL } from "@/lib/tiles";

const revision = spawnSync("git", ["rev-parse", "HEAD"], { encoding: "utf-8" }).stdout?.trim() || crypto.randomUUID();

export const { dynamic, dynamicParams, revalidate, generateStaticParams, GET } = createSerwistRoute({
  // The installed app opens on /explore, so it and its map overlay work offline from the first launch; /record
  // opens in flight mode too (its code is lazy, but the page shell and chunks are precached with it).
  additionalPrecacheEntries: [
    { url: "/~offline", revision },
    { url: "/explore", revision },
    { url: "/record", revision },
    // Every hike opens from this one page (sw.ts maps /activities?id=… to it), so one recorded here opens in flight mode.
    { url: "/activities", revision },
    // Lists what's downloaded, so it opens with no signal even if it was never visited.
    { url: "/saved", revision },
    { url: "/trails.geojson", revision },
  ],
  // Map fonts and icons load with the map; a trail download keeps them (lib/downloads/page-pack.ts), not every install.
  globIgnores: ["**/node_modules/**/*", "public/map/**/*", "public/tiles-dev/**/*"],
  swSrc: "app/sw.ts",
  useNativeEsbuild: true,
  // Next.js doesn't build this file, so it doesn't fill in the variable lib/tiles.ts reads.
  esbuildOptions: { define: { "process.env.NEXT_PUBLIC_TILES_URL": JSON.stringify(TILES_URL) } },
});
