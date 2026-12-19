// Postgres is Reship's source of truth (DATABASE_URL). Airtable gets a copy
// of shipped projects (see airtable.js); nothing is ever read back from it.
import { SQL } from "bun";

const URL_ = process.env.DATABASE_URL || "";
if (!URL_) throw new Error("DATABASE_URL is required (postgres://user:pass@host:5432/db)");
// Orchard puts Postgres behind PgBouncer in transaction mode, so no named
// prepared statements and no session-level state (advisory locks, SET):
// anything that must hold a lock does it inside one transaction.
export const sql = new SQL(URL_, { max: Number(process.env.DATABASE_POOL || 10), prepare: false });

// Each entry runs once, in order, inside a transaction.
const MIGRATIONS = [
  `CREATE TABLE users (
    sub text PRIMARY KEY,
    name text,
    nickname text,
    email text,
    slack_id text,
    verification text,
    ysws_eligible boolean,
    -- Sealed JSON from the ship-time consent: names, email, address, birthday.
    identity text,
    identity_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE TABLE hackatime (
    user_sub text PRIMARY KEY,
    token text NOT NULL,
    hackatime_id text,
    slack_id text,
    trust_level text,
    connected_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE TABLE settings (key text PRIMARY KEY, value jsonb NOT NULL);
  INSERT INTO settings (key, value) VALUES ('slots', '10');
  -- status: draft -> queued -> review -> changes | approved | rejected -> fulfilled
  CREATE TABLE reships (
    id text PRIMARY KEY,
    user_sub text NOT NULL,
    program text NOT NULL,
    project text NOT NULL,
    project_url text NOT NULL,
    hours double precision NOT NULL,
    wish text NOT NULL,
    wish_url text,
    hackatime_projects jsonb NOT NULL DEFAULT '[]',
    tracked_seconds double precision,
    status text NOT NULL DEFAULT 'draft',
    -- Collected when shipping.
    code_url text,
    playable_url text,
    description text,
    screenshot text,
    identity text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    queued_at timestamptz,
    shipped_at timestamptz,
    due_at timestamptz,
    reviewed_at timestamptz,
    fulfilled_at timestamptz,
    -- Ari: ari_state is pending (to send), sent, or null (not shipped).
    ari_id text,
    ari_state text,
    ari_phase text,
    ari_error text,
    ari_next_at timestamptz,
    ari_polled_at timestamptz,
    approved_hours double precision,
    review jsonb,
    -- Airtable mirror.
    airtable_id text,
    airtable_dirty boolean NOT NULL DEFAULT false,
    airtable_screenshot text,
    airtable_error text,
    airtable_synced_at timestamptz,
    unified_requested_at timestamptz
  );
  CREATE INDEX reships_user ON reships (user_sub, created_at DESC);
  CREATE INDEX reships_status ON reships (status, queued_at);
  CREATE INDEX reships_dirty ON reships (updated_at) WHERE airtable_dirty;
  CREATE TABLE screenshots (
    id text PRIMARY KEY,
    user_sub text NOT NULL,
    mime text NOT NULL,
    bytes bytea NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE TABLE ari_deliveries (
    delivery_id text PRIMARY KEY,
    event text,
    external_id text,
    received_at timestamptz NOT NULL DEFAULT now()
  );
  -- Work for other systems that outlives the row it was about (withdrawals,
  -- Airtable deletes).
  CREATE TABLE outbox (
    id bigserial PRIMARY KEY,
    kind text NOT NULL,
    payload jsonb NOT NULL,
    attempts int NOT NULL DEFAULT 0,
    last_error text,
    run_after timestamptz NOT NULL DEFAULT now()
  );
  -- Who runs the background worker (see worker.js).
  CREATE TABLE leases (name text PRIMARY KEY, holder text NOT NULL, until timestamptz NOT NULL);
  -- Data fetched from elsewhere (the Airtable program list). Earlier versions
  -- made it themselves, so it may already exist with rows worth keeping.
  CREATE TABLE IF NOT EXISTS cache (key text PRIMARY KEY, value text NOT NULL, fetched_at bigint NOT NULL);`,
];

// Before this schema, the server made reships and hackatime itself (epoch-ms
// bigints, JSON in text). Those tables are renamed to legacy_* and their rows
// copied across: submitted reships were never sent for review, so they become
// drafts, ready to ship. The legacy tables stay until someone drops them.
async function adoptLegacy(tx) {
  const [{ old }] = await tx`SELECT to_regclass('public.reships') IS NOT NULL AS old`;
  if (!old) return false;
  await tx.unsafe(`ALTER TABLE reships RENAME TO legacy_reships;
    ALTER INDEX IF EXISTS reships_user RENAME TO legacy_reships_user;
    ALTER TABLE IF EXISTS hackatime RENAME TO legacy_hackatime;
    ALTER TABLE legacy_reships RENAME CONSTRAINT reships_pkey TO legacy_reships_pkey;`);
  const [{ ht }] = await tx`SELECT to_regclass('public.legacy_hackatime') IS NOT NULL AS ht`;
  if (ht) await tx.unsafe(`ALTER TABLE legacy_hackatime RENAME CONSTRAINT hackatime_pkey TO legacy_hackatime_pkey`);
  return ht ? "both" : "reships";
}
async function copyLegacy(tx, which) {
  const moved = await tx.unsafe(`INSERT INTO reships (id, user_sub, program, project, project_url, hours, wish, wish_url,
      hackatime_projects, tracked_seconds, status, created_at, fulfilled_at)
    SELECT id, user_sub, program, project, project_url, hours, wish, wish_url,
      coalesce(hackatime_projects::jsonb, '[]'::jsonb), tracked_seconds,
      CASE WHEN status = 'fulfilled' THEN 'fulfilled' ELSE 'draft' END,
      to_timestamp(submitted_at / 1000.0),
      CASE WHEN status = 'fulfilled' THEN now() END
    FROM legacy_reships ON CONFLICT (id) DO NOTHING`);
  if (which === "both")
    await tx.unsafe(`INSERT INTO hackatime (user_sub, token, hackatime_id, slack_id, trust_level, connected_at)
      SELECT user_sub, token, hackatime_id, slack_id, trust_level, to_timestamp(connected_at / 1000.0)
      FROM legacy_hackatime ON CONFLICT (user_sub) DO NOTHING`);
  console.log(`db: copied ${moved.count} reships from the old tables`);
}

export async function migrate() {
  await sql`CREATE TABLE IF NOT EXISTS schema_version (version int PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`;
  // One process migrates at a time.
  await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(83017)`;
    const [{ v }] = await tx`SELECT coalesce(max(version), 0)::int AS v FROM schema_version`;
    const legacy = v === 0 && (await adoptLegacy(tx));
    for (let i = v; i < MIGRATIONS.length; i++) {
      await tx.unsafe(MIGRATIONS[i]);
      if (i === 0 && legacy) await copyLegacy(tx, legacy);
      await tx`INSERT INTO schema_version (version) VALUES (${i + 1})`;
      console.log(`db: migrated to v${i + 1}`);
    }
  });
}

export async function getSetting(key, fallback) {
  const [row] = await sql`SELECT value FROM settings WHERE key = ${key}`;
  return row ? row.value : fallback;
}
export async function setSetting(key, value) {
  // Through text: Postgres won't take a bare number or string as jsonb.
  await sql`INSERT INTO settings (key, value) VALUES (${key}, ${JSON.stringify(value)}::text::jsonb)
    ON CONFLICT (key) DO UPDATE SET value = excluded.value`;
}
