import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { type AlertsFile, alertsFileSchema } from "@trailaroo/core";
import { AwsClient } from "aws4fetch";

/** Where `conditions/alerts.json` lives. M3's `apiPublisher` will be a third implementation of this. */
export type Publisher = { read(): Promise<AlertsFile | undefined>; write(file: AlertsFile): Promise<void> };

const KEY = "conditions/alerts.json";
const LOCAL_PATH = ".data/conditions/alerts.json";
/** One R2 GET or PUT. A hung request must not hold the run past Railway's next cron slot. */
const R2_TIMEOUT_MS = 30_000;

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

const R2_VARS = ["R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET"] as const;

/**
 * R2 when all four R2_* variables are set; the local file when none are and NODE_ENV isn't "production". Anything else
 * throws (the run exits 1 with an error check-in), so a typo never quietly writes to a container's throwaway disk.
 */
export function choosePublisher(
  env: Record<string, string | undefined>,
  onInvalid: (message: string) => void = console.warn,
): { publisher: Publisher; where: string } {
  const missing = R2_VARS.filter((k) => !env[k]);
  if (missing.length === 0) {
    const r2 = Object.fromEntries(R2_VARS.map((k) => [k, env[k] ?? ""])) as R2Env;
    return { publisher: r2Publisher(r2, onInvalid), where: `R2 bucket ${r2.R2_BUCKET}` };
  }
  if (missing.length < R2_VARS.length) throw new Error(`R2 is half set up: missing ${missing.join(", ")}`);
  if (env.NODE_ENV === "production") throw new Error(`no R2 variables in production (${R2_VARS.join(", ")}); refusing to write a local file`);
  return { publisher: filePublisher(LOCAL_PATH, onInvalid), where: `local file ${LOCAL_PATH}` };
}

export function r2Publisher(env: R2Env, onInvalid: (message: string) => void = console.warn, timeoutMs = R2_TIMEOUT_MS): Publisher {
  const aws = new AwsClient({ accessKeyId: env.R2_ACCESS_KEY_ID, secretAccessKey: env.R2_SECRET_ACCESS_KEY, service: "s3", region: "auto" });
  const url = `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${env.R2_BUCKET}/${KEY}`;
  // Signed by aws4fetch, sent by our own fetch with the timeout's signal: a signal copied into a signed Request isn't
  // reliably honoured, and a failed run is simply retried by the next cron slot.
  const send = async (init: RequestInit) => fetch(await aws.sign(url, init), { signal: AbortSignal.timeout(timeoutMs) });
  /** "HTTP 403 (SignatureDoesNotMatch)": R2's own error code says which setting is wrong; it never holds a secret. */
  const failure = async (what: string, res: Response) => {
    const code = /<Code>([A-Za-z]{1,64})<\/Code>/.exec(await res.text().catch(() => ""))?.[1];
    return new Error(`R2 ${what} failed: HTTP ${res.status}${code ? ` (${code})` : ""}`);
  };
  return {
    async read() {
      const res = await send({ method: "GET" });
      if (res.status === 404) return undefined;
      if (!res.ok) throw await failure("read", res);
      return validate(await res.text(), onInvalid);
    },
    async write(file) {
      const res = await send({
        method: "PUT",
        headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=60" },
        body: JSON.stringify(file),
      });
      if (!res.ok) throw await failure("write", res);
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
