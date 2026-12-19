// Reship's Airtable base (RESHIP_AIRTABLE_BASE) mirrors shipped reships into
// its "YSWS Project Submission" table, the standard component that submits to
// the Unified YSWS DB when "Automation - Submit to Unified YSWS" is ticked.
//
// Postgres stays the source of truth: rows are written here, never read back.
// Every request goes through the shared Airtable queue (1 a second per base);
// the worker sends at most one batch of 10 per tick and skips Airtable while
// the base is locked out after a 429.
import { sql } from "./db.js";
import { airtableFetch, airtableLockedOut } from "./airtable-queue.js";
import { unlockIdentity } from "./crypto.js";

const env = process.env;
const BASE = env.RESHIP_AIRTABLE_BASE || "";
const PAT = env.RESHIP_AIRTABLE_PAT || "";
const TABLE = env.RESHIP_AIRTABLE_TABLE || "YSWS Project Submission";
const PUBLIC_URL = (env.PUBLIC_URL || "").replace(/\/$/, "");
export const airtableReady = () => !!(BASE && PAT);
export const airtableBusy = () => airtableLockedOut(BASE);

// Reship's own columns, added next to the component's by ensureFields().
export const STATUS_LABELS = {
  queued: "Queued",
  review: "In review",
  changes: "Needs changes",
  approved: "Approved",
  rejected: "Rejected",
  fulfilled: "Fulfilled",
};
const EXTRA_FIELDS = [
  { name: "Reship ID", type: "singleLineText" },
  {
    name: "Reship Status",
    type: "singleSelect",
    options: { choices: Object.values(STATUS_LABELS).map((name) => ({ name })) },
  },
  { name: "Stuck In", type: "singleLineText" },
  { name: "Reward", type: "multilineText" },
  { name: "Reward URL", type: "url" },
  { name: "Declared Hours", type: "number", options: { precision: 2 } },
  { name: "Hackatime Tracked Hours", type: "number", options: { precision: 1 } },
  { name: "Slack ID", type: "singleLineText" },
  { name: "Ari Submission ID", type: "singleLineText" },
  { name: "Ari Note to Maker", type: "multilineText" },
  { name: "Shipped At", type: "dateTime", options: { dateFormat: { name: "iso" }, timeFormat: { name: "24hour" }, timeZone: "utc" } },
  { name: "Due At", type: "dateTime", options: { dateFormat: { name: "iso" }, timeFormat: { name: "24hour" }, timeZone: "utc" } },
];

async function api(path, init = {}) {
  const res = await airtableFetch(BASE, `https://api.airtable.com/v0/${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${PAT}`, "Content-Type": "application/json", ...init.headers },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(`Airtable ${res.status}: ${data?.error?.message || data?.error?.type || data?.error || "error"}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

// Adds whichever of Reship's columns the table doesn't have yet. Needs the
// token's schema.bases:write scope; without it, logs what to add by hand.
export async function ensureFields() {
  if (!airtableReady()) return;
  const { tables } = await api(`meta/bases/${BASE}/tables`);
  const table = tables.find((t) => t.name === TABLE || t.id === TABLE);
  if (!table) throw new Error(`Airtable: no table "${TABLE}" in ${BASE}`);
  const have = new Set(table.fields.map((f) => f.name));
  for (const f of EXTRA_FIELDS.filter((f) => !have.has(f.name))) {
    const add = () => api(`meta/bases/${BASE}/tables/${table.id}/fields`, { method: "POST", body: JSON.stringify(f) });
    try {
      // After a 429 the queue waits out the lockout, so one retry is enough.
      await add().catch((err) => (err.status === 429 ? add() : Promise.reject(err)));
      console.log(`airtable: added field "${f.name}"`);
    } catch (err) {
      console.error(`airtable: couldn't add field "${f.name}" (${err.message}); add it by hand as ${f.type}`);
    }
  }
}

const githubUser = (url) => {
  try {
    const u = new URL(url);
    return u.hostname === "github.com" ? u.pathname.split("/")[1] || null : null;
  } catch {
    return null;
  }
};
const hoursText = (sec) => (sec == null ? null : Math.round(sec / 360) / 10);
const join = (...parts) => parts.filter((p) => p && String(p).trim()).join("\n\n") || null;

// One row's fields. Personal details come from the identity sealed when the
// reship shipped. Hours and justification are written once Ari approves.
export function fieldsFor(r, hackatimeId) {
  const who = unlockIdentity(r.identity) || {};
  const a = who.address || {};
  const j = r.review?.justification || {};
  const approved = r.status === "approved" || r.status === "fulfilled";
  const f = {
    "Reship ID": r.id,
    "Reship Status": STATUS_LABELS[r.status] || r.status,
    "Stuck In": r.program,
    Reward: r.wish,
    "Reward URL": r.wish_url || null,
    "Declared Hours": r.hours,
    "Hackatime Tracked Hours": hoursText(r.tracked_seconds),
    "Slack ID": who.slackId || null,
    "Ari Submission ID": r.ari_id || null,
    "Ari Note to Maker": r.review?.note_to_maker || null,
    "Shipped At": r.shipped_at ? new Date(r.shipped_at).toISOString() : null,
    "Due At": r.due_at ? new Date(r.due_at).toISOString() : null,
    "Code URL": r.code_url,
    "Playable URL": r.playable_url,
    Description: r.description,
    "GitHub Username": githubUser(r.code_url),
    "First Name": who.givenName || null,
    "Last Name": who.familyName || null,
    Email: who.email || null,
    "Address (Line 1)": a.line1 || null,
    "Address (Line 2)": a.line2 || null,
    City: a.city || null,
    "State / Province": a.region || null,
    Country: a.country || null,
    "ZIP / Postal Code": a.postalCode || null,
    Birthday: who.birthdate || null,
    "Justification - Hackatime Project Name(s) + Date Range(s)": j.hackatime_projects || (r.hackatime_projects || []).join(", ") || null,
    "Justification - Submitter Hackatime ID": j.hackatime_user_id || hackatimeId || null,
  };
  if (approved) {
    Object.assign(f, {
      "Optional - Override Hours Spent": r.approved_hours,
      "Justification - Lapse Links, comma-separated": j.lapse_links || null,
      "Justification - Specific Technical Features": j.technical_features || null,
      "Justification - Deflation Justification": j.deflation_reason || null,
      "Justification - Alternate Tracking Method": j.time_evidence || null,
      "Justification - Additional Justification": join(
        j.hours_reasoning,
        j.supporting_evidence,
        j.additional_justification,
        r.ari_id && `Reviewed on Ari (Hack Club's review platform), submission ${r.ari_id}. Reship ID ${r.id}.`,
      ),
    });
    if (r.unified_requested_at) f["Automation - Submit to Unified YSWS"] = true;
  }
  // Attachments are fetched again whenever they're sent, so only on change.
  if (r.screenshot && r.screenshot !== r.airtable_screenshot) f.Screenshot = [{ url: `${PUBLIC_URL}/media/${r.screenshot}`, filename: `${r.id}.png` }];
  return f;
}

// Upserts up to 10 changed reships, matched on "Reship ID". Drafts never go
// to Airtable.
export async function syncDirty() {
  if (!airtableReady() || airtableBusy()) return 0;
  const rows = await sql`SELECT r.*, h.hackatime_id FROM reships r LEFT JOIN hackatime h ON h.user_sub = r.user_sub
    WHERE r.airtable_dirty AND r.status <> 'draft' ORDER BY r.updated_at LIMIT 10`;
  if (!rows.length) return 0;
  const stamp = rows.map((r) => [r.id, new Date(r.updated_at).getTime()]);
  try {
    const data = await api(`${BASE}/${encodeURIComponent(TABLE)}`, {
      method: "PATCH",
      body: JSON.stringify({
        performUpsert: { fieldsToMergeOn: ["Reship ID"] },
        typecast: true,
        records: rows.map((r) => ({ fields: fieldsFor(r, r.hackatime_id) })),
      }),
    });
    const ids = new Map(data.records.map((rec) => [rec.fields["Reship ID"], rec.id]));
    for (const [id, at] of stamp) {
      const r = rows.find((x) => x.id === id);
      // Only clear the flag if nothing changed while we were sending.
      await sql`UPDATE reships SET airtable_id = ${ids.get(id) || r.airtable_id}, airtable_screenshot = ${r.screenshot},
        airtable_error = NULL, airtable_synced_at = now(),
        airtable_dirty = (date_trunc('milliseconds', updated_at) > ${new Date(at)})
        WHERE id = ${id}`;
    }
    return rows.length;
  } catch (err) {
    console.error("airtable: sync failed:", err.message);
    await sql`UPDATE reships SET airtable_error = ${err.message.slice(0, 500)} WHERE id = ANY(${sql.array(rows.map((r) => r.id))})`;
    return 0;
  }
}

export async function deleteRecord(recordId) {
  if (!airtableReady() || !recordId) return;
  try {
    await api(`${BASE}/${encodeURIComponent(TABLE)}/${recordId}`, { method: "DELETE" });
  } catch (err) {
    if (err.status !== 404) throw err;
  }
}
