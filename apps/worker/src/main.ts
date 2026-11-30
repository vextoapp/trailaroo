import { runConditions } from "./conditions";
import { fetchFeed } from "./feeds/fetch";
import { startMonitor } from "./monitor";
import { choosePublisher } from "./publish";

const roles = (process.env.WORKER_ROLES ?? "").split(",").map((r) => r.trim());
if (!roles.includes("conditions")) {
  console.log(`WORKER_ROLES is "${process.env.WORKER_ROLES ?? ""}": no conditions role, nothing to do`);
  process.exit(0);
}

const monitor = await startMonitor(process.env.SENTRY_DSN || undefined);
const done = monitor.checkIn();
let writeFailed = false;
let anyFeedFailed = false;

try {
  const onInvalid = (message: string) => {
    console.warn(message);
    monitor.warn(message);
  };
  // Throws on half-set R2 variables, or none in production: caught below, exit 1 with an error check-in.
  const { publisher, where } = choosePublisher(process.env, onInvalid);
  console.log(`publishing to ${where}`);

  const { file, failed } = await runConditions({
    fetchFeed,
    publisher,
    now: () => new Date(),
    report: (feed, err) => monitor.report(feed, err),
    onUnknownType: (message) => {
      console.warn(message);
      monitor.warn(message);
    },
  });
  anyFeedFailed = failed.length > 0;
  for (const id of ["rfs", "esa", "npws"] as const) {
    const f = file.feeds[id];
    const count = id === "npws" ? `${file.parkAlerts.length} park alerts` : `${file.fire.filter((x) => x.source === id).length} districts`;
    console.log(f.ok ? `${id}: ok, ${count}` : `${id}: failed (${f.error}), kept the last good copy: ${count}`);
  }
} catch (err) {
  writeFailed = true;
  console.error(`run failed: ${err instanceof Error ? err.message : String(err)}`);
  monitor.fail(err instanceof Error ? err : new Error(String(err)));
}

done(writeFailed || anyFeedFailed ? "error" : "ok");
await monitor.flush();
process.exit(writeFailed ? 1 : 0);
