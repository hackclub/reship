// Background work, every few seconds: move the line into free slots, send
// ships to Ari, run the outbox, mirror changes to Airtable, poll Ari phases.
// A lease row keeps it to one running copy across instances (a session
// advisory lock would leak through the transaction-mode pooler).
import { randomBytes } from "node:crypto";
import { sql } from "./db.js";
import { fillSlots } from "./reships.js";
import { ariReady, pollPhases, sendPending, withdraw } from "./ari.js";
import { airtableBusy, airtableReady, deleteRecord, syncDirty } from "./airtable.js";

const TICK = Number(process.env.WORKER_TICK_MS || 5000);
let running = false;
const ME = randomBytes(8).toString("hex");
const LEASE_SECONDS = 300; // a crashed holder blocks others this long at most

export async function enqueue(kind, payload) {
  await sql`INSERT INTO outbox (kind, payload) VALUES (${kind}, ${payload})`;
}

async function runOutbox() {
  const jobs = await sql`SELECT * FROM outbox WHERE run_after <= now() ORDER BY id LIMIT 10`;
  for (const job of jobs) {
    try {
      if (job.kind === "ari_withdraw") {
        if (!ariReady()) continue;
        await withdraw(job.payload.externalId);
      } else if (job.kind === "airtable_delete") {
        if (!airtableReady() || airtableBusy()) continue;
        await deleteRecord(job.payload.recordId);
      } else console.warn("outbox: unknown kind", job.kind);
      await sql`DELETE FROM outbox WHERE id = ${job.id}`;
    } catch (err) {
      const wait = Math.min(3600, 30 * 2 ** job.attempts);
      console.error(`outbox: ${job.kind} #${job.id} failed:`, err.message);
      await sql`UPDATE outbox SET attempts = attempts + 1, last_error = ${err.message.slice(0, 500)},
        run_after = now() + make_interval(secs => ${wait}) WHERE id = ${job.id}`;
    }
  }
}

export async function tick() {
  if (running) return;
  running = true;
  try {
    const got = await sql`INSERT INTO leases (name, holder, until)
      VALUES ('worker', ${ME}, now() + make_interval(secs => ${LEASE_SECONDS}))
      ON CONFLICT (name) DO UPDATE SET holder = excluded.holder, until = excluded.until
      WHERE leases.until < now() OR leases.holder = excluded.holder
      RETURNING holder`;
    if (!got.length) return;
    try {
      await fillSlots();
      await sendPending();
      await runOutbox();
      await syncDirty();
      await pollPhases();
    } finally {
      await sql`UPDATE leases SET until = now() WHERE name = 'worker' AND holder = ${ME}`;
    }
  } catch (err) {
    console.error("worker:", err);
  } finally {
    running = false;
  }
}

export function startWorker() {
  if (process.env.WORKER === "off") return;
  setInterval(tick, TICK);
  setTimeout(tick, 1000);
}
