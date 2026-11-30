import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { type AlertsFile, alertsFileSchema } from "@trailaroo/core";
import { AwsClient } from "aws4fetch";

/** Where `conditions/alerts.json` lives. M3's `apiPublisher` will be a third implementation of this. */
export type Publisher = { read(): Promise<AlertsFile | undefined>; write(file: AlertsFile): Promise<void> };

const KEY = "conditions/alerts.json";

/** A previous file that isn't ours (bad JSON or bad shape) counts as no previous file; `onInvalid` says why. */
function validate(text: string, onInvalid: (message: string) => void): AlertsFile | undefined {
  try {
    const parsed = alertsFileSchema.safeParse(JSON.parse(text));
    if (parsed.success) return parsed.data;
    onInvalid("previous alerts file failed the schema, ignoring it");
  } catch {
    onInvalid("previous alerts file is not JSON, ignoring it");
  }
  return undefined;
}

export type R2Env = { R2_ACCOUNT_ID: string; R2_ACCESS_KEY_ID: string; R2_SECRET_ACCESS_KEY: string; R2_BUCKET: string };

export function r2Publisher(env: R2Env, onInvalid: (message: string) => void = console.warn): Publisher {
  const aws = new AwsClient({ accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY, service: "s3", region: "auto" });
  const url = `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${env.R2_BUCKET}/${KEY}`;
  return {
    async read() {
      const res = await aws.fetch(url, { method: "GET" });
      if (res.status === 404) return undefined;
      if (!res.ok) throw new Error(`R2 read failed: HTTP ${res.status}`);
      return validate(await res.text(), onInvalid);
    },
    async write(file) {
      const res = await aws.fetch(url, {
        method: "PUT",
        headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=60" },
        body: JSON.stringify(file),
      });
      if (!res.ok) throw new Error(`R2 write failed: HTTP ${res.status}`);
    },
  };
}

/** Local runs and tests. Writes through a temporary file so a reader never sees half a file. */
export function filePublisher(path: string, onInvalid: (message: string) => void = console.warn): Publisher {
  return {
    async read() {
      let text: string;
      try {
        text = await readFile(path, "utf8");
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw err;
      }
      return validate(text, onInvalid);
    },
    async write(file) {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(`${path}.tmp`, JSON.stringify(file));
      await rename(`${path}.tmp`, path);
    },
  };
}
