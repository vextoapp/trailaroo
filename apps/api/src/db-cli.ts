// Railway's pre-deploy step on real Postgres: `node dist/db-cli.js` applies migrations, then imports trails.json.
// `migrate` or `import` runs one of the two.
import { trailFile, trailPhotos } from "@trailaroo/core/trails";
import { importTrails, openDatabase } from "@trailaroo/db";

const [command = "deploy"] = process.argv.slice(2);
const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set");
if (!["deploy", "migrate", "import"].includes(command)) throw new Error("usage: db-cli [deploy|migrate|import]");

const database = await openDatabase(url);
try {
  if (command !== "import") {
    await database.migrate();
    console.log("migrations applied");
  }
  if (command !== "migrate") {
    const r = await importTrails(database.db, trailFile, trailPhotos);
    console.log(`trails: ${r.added} added, ${r.updated} updated, ${r.closed} closed, ${r.unchanged} unchanged`);
  }
} finally {
  await database.close();
}
