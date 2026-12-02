import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, normalize } from "node:path";
import { AwsClient } from "aws4fetch";

/** public: served by the CDN to everyone. private: originals (with their metadata) and photos waiting for a moderator. */
export type Area = "public" | "private";
export type PhotoStore = {
  put(area: Area, key: string, bytes: Uint8Array, type: string): Promise<void>;
  get(area: Area, key: string): Promise<Uint8Array | undefined>;
  remove(area: Area, key: string): Promise<void>;
  /** The URL a browser loads a public file from. */
  publicUrl(key: string): string;
  /** Where files live, for the logs. */
  where: string;
};

const TIMEOUT_MS = 30_000;
const KEY = /^[a-z0-9/_.-]+$/;
const checkKey = (key: string) => {
  if (!KEY.test(key) || key.includes("..")) throw new Error(`bad storage key ${key}`);
  return key;
};

/** Local folders for dev and tests; the API serves the public one at /v1/photos/files/. */
export function localStore(root = ".data/photos", publicBase = "/v1/photos/files"): PhotoStore {
  const path = (area: Area, key: string) => normalize(join(root, area, checkKey(key)));
  return {
    async put(area, key, bytes) {
      const p = path(area, key);
      await mkdir(dirname(p), { recursive: true });
      await writeFile(p, bytes);
    },
    async get(area, key) {
      return readFile(path(area, key)).catch(() => undefined);
    },
    async remove(area, key) {
      await rm(path(area, key), { force: true });
    },
    publicUrl: (key) => `${publicBase}/${checkKey(key)}`,
    where: `local folder ${root}`,
  };
}

export type R2PhotoEnv = { R2_ACCOUNT_ID: string; R2_ACCESS_KEY_ID: string; R2_SECRET_ACCESS_KEY: string; R2_PHOTOS_BUCKET: string; R2_PRIVATE_BUCKET: string; PHOTOS_PUBLIC_URL: string };

/** Cloudflare R2: the public bucket sits behind the CDN (PHOTOS_PUBLIC_URL); the private one has no public access. */
export function r2Store(env: R2PhotoEnv): PhotoStore {
  const aws = new AwsClient({ accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY, service: "s3", region: "auto" });
  const url = (area: Area, key: string) =>
    `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${area === "public" ? env.R2_PHOTOS_BUCKET : env.R2_PRIVATE_BUCKET}/${checkKey(key)}`;
  const send = async (u: string, init: RequestInit) => fetch(await aws.sign(u, init), { signal: AbortSignal.timeout(TIMEOUT_MS) });
  return {
    async put(area, key, bytes, type) {
      const res = await send(url(area, key), {
        method: "PUT",
        body: bytes,
        headers: { "Content-Type": type, "Cache-Control": area === "public" ? "public, max-age=31536000, immutable" : "private, no-store" },
      });
      if (!res.ok) throw new Error(`R2 put failed: HTTP ${res.status}`);
    },
    async get(area, key) {
      const res = await send(url(area, key), { method: "GET" });
      if (res.status === 404) return undefined;
      if (!res.ok) throw new Error(`R2 get failed: HTTP ${res.status}`);
      return new Uint8Array(await res.arrayBuffer());
    },
    async remove(area, key) {
      const res = await send(url(area, key), { method: "DELETE" });
      if (!res.ok && res.status !== 404) throw new Error(`R2 delete failed: HTTP ${res.status}`);
    },
    publicUrl: (key) => `${env.PHOTOS_PUBLIC_URL.replace(/\/$/, "")}/${checkKey(key)}`,
    where: `R2 buckets ${env.R2_PHOTOS_BUCKET} (public) and ${env.R2_PRIVATE_BUCKET} (private)`,
  };
}

/** Production without R2 settings: uploads are refused (503) rather than written to a container's throwaway disk. */
export const disabledStore: PhotoStore = {
  put: async () => {
    throw new PhotosUnavailable();
  },
  get: async () => undefined,
  remove: async () => {},
  publicUrl: (key) => `/v1/photos/files/${key}`,
  where: "nowhere: photo uploads are off until R2 is set up",
};
export class PhotosUnavailable extends Error {}

const R2_PHOTO_VARS = ["R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_PHOTOS_BUCKET", "R2_PRIVATE_BUCKET", "PHOTOS_PUBLIC_URL"] as const;

/**
 * R2 when every R2 photo setting is present; uploads off on any real site without them (NODE_ENV=production or an
 * https BETTER_AUTH_URL, so a forgotten NODE_ENV can't turn on the local folder); a local folder otherwise (dev, tests).
 * Half set up throws.
 */
export function chooseStore(env: Record<string, string | undefined>): PhotoStore {
  const missing = R2_PHOTO_VARS.filter((k) => !env[k]);
  if (missing.length === 0) return r2Store(Object.fromEntries(R2_PHOTO_VARS.map((k) => [k, env[k] ?? ""])) as R2PhotoEnv);
  if (missing.length < R2_PHOTO_VARS.length) throw new Error(`R2 photo storage is half set up: missing ${missing.join(", ")}`);
  const realSite = env.NODE_ENV === "production" || (env.BETTER_AUTH_URL ?? "").startsWith("https://");
  return realSite ? disabledStore : localStore();
}
