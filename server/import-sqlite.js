// One-off: copy rows from the old SQLite store into Postgres.
//   DATABASE_URL=... bun server/import-sqlite.js path/to/reship.db
// Start the server once first so the tables exist. Rows already in Postgres
// (same id / user_sub) are left alone, so running it twice is harmless.
import { Database } from "bun:sqlite";
import { SQL } from "bun";

const file = process.argv[2];
if (!file || !process.env.DATABASE_URL) {
  console.error("usage: DATABASE_URL=... bun server/import-sqlite.js <reship.db>");
  process.exit(1);
}
const lite = new Database(file, { readonly: true });
const sql = new SQL(process.env.DATABASE_URL);

const cols = new Set(lite.query("PRAGMA table_info(reships)").all().map((c) => c.name));
let reships = 0;
for (const r of lite.query("SELECT * FROM reships").all()) {
  const row = {
    id: r.id,
    user_sub: r.user_sub,
    program: r.program,
    project: r.project,
    project_url: r.project_url,
    hours: r.hours,
    wish: r.wish,
    wish_url: r.wish_url,
    status: r.status,
    submitted_at: r.submitted_at,
    due_at: r.due_at,
    hackatime_projects: cols.has("hackatime_projects") ? r.hackatime_projects : null,
    tracked_seconds: cols.has("tracked_seconds") ? r.tracked_seconds : null,
  };
  const res = await sql`INSERT INTO reships ${sql(row)} ON CONFLICT (id) DO NOTHING`;
  reships += res.count;
}
let hackatime = 0;
for (const h of lite.query("SELECT * FROM hackatime").all()) {
  const res = await sql`INSERT INTO hackatime ${sql(h)} ON CONFLICT (user_sub) DO NOTHING`;
  hackatime += res.count;
}
console.log(`imported ${reships} reships, ${hackatime} hackatime connections`);
await sql.close();
