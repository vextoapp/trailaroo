// Uploads one photo with its own Idempotency-Key, retrying the same key on lost signal or a server error,
// so a retry never stores the photo twice. Photos don't go through the outbox (it holds JSON, not files).
import { type ApiUpload, apiUploadSchema } from "@trailaroo/core/api";
import { v7 as uuidv7 } from "uuid";
import { lastAccount } from "./account";

export type UploadError = "too_large" | "unsupported_type" | "unreadable" | "photos_unavailable" | "offline" | "failed";
export const MAX_BYTES = 15 * 1024 * 1024;
export const ACCEPT = "image/jpeg,image/png,image/webp";

export async function uploadPhoto(file: File, trailSlug: string, tries = 3): Promise<ApiUpload | { error: UploadError }> {
  if (file.size > MAX_BYTES) return { error: "too_large" };
  if (!ACCEPT.split(",").includes(file.type)) return { error: "unsupported_type" };
  const key = uuidv7();
  const owner = lastAccount(); // whoever picked it: the API refuses it if someone else has signed in by the time it gets there
  for (let attempt = 1; attempt <= tries; attempt++) {
    const form = new FormData();
    form.set("file", file);
    form.set("trailSlug", trailSlug);
    try {
      const res = await fetch("/v1/photos", { method: "POST", headers: { "Idempotency-Key": key, ...(owner === undefined ? {} : { "X-Account-Id": owner }) }, body: form, credentials: "same-origin" });
      if (res.ok) return apiUploadSchema.parse(await res.json());
      const code = ((await res.json().catch(() => ({}))) as { error?: string }).error;
      if (res.status < 500 && res.status !== 409 && res.status !== 429) return { error: (["too_large", "unsupported_type", "unreadable"].includes(code ?? "") ? code : "failed") as UploadError };
      if (res.status === 503 && code === "photos_unavailable") return { error: "photos_unavailable" };
    } catch {
      if (!navigator.onLine) return { error: "offline" };
    }
    await new Promise((r) => setTimeout(r, 1000 * attempt));
  }
  return { error: "failed" };
}
