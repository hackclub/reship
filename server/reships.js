// Reships and their lifecycle.
//
//   draft     saved from onboarding; nothing sent anywhere
//   queued    shipped while every slot was taken: waiting in line
//   review    holds a slot; sent to Ari, 7-day clock running
//   changes   Ari asked for changes; still holds its slot
//   approved  Ari approved; holds its slot until the reward is sent
//   rejected  Ari rejected; slot freed
//   fulfilled reward sent; slot freed
//
// Only `slots` reships can be in review, changes or approved at once. The rest
// wait in line, oldest first, and move up when a slot frees.
import { randomBytes } from "node:crypto";
import { sql, getSetting } from "./db.js";

export const GUARANTEE_DAYS = 7;
export const HOLDS_SLOT = ["review", "changes", "approved"];
export const SHIPPED = ["queued", "review", "changes", "approved", "rejected", "fulfilled"];
const DEFAULT_SLOTS = Number(process.env.RESHIP_SLOTS || 10);

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const reshipId = () => "RS-" + [...randomBytes(6)].map((b) => ALPHABET[b % ALPHABET.length]).join("");

export async function slotCount() {
  const n = Number(await getSetting("slots", DEFAULT_SLOTS));
  return Number.isInteger(n) && n >= 0 ? n : DEFAULT_SLOTS;
}

// Slots in use, the line, and where each queued reship stands.
export async function slotState() {
  const slots = await slotCount();
  const [{ taken }] = await sql`SELECT count(*)::int AS taken FROM reships WHERE status = ANY(${sql.array(HOLDS_SLOT)})`;
  const line = await sql`SELECT id FROM reships WHERE status = 'queued' ORDER BY queued_at, id`;
  return { slots, taken, free: Math.max(0, slots - taken), queued: line.length, positions: new Map(line.map((r, i) => [r.id, i + 1])) };
}

const dueFrom = (now) => new Date(now.getTime() + GUARANTEE_DAYS * 864e5);

// Moves reships from the line into free slots. Serialised with an advisory
// lock so two requests can't both take the last slot.
export async function fillSlots() {
  const moved = await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(83018)`;
    const [row] = await tx`SELECT value FROM settings WHERE key = 'slots'`;
    const slots = Number(row?.value ?? DEFAULT_SLOTS);
    const [{ taken }] = await tx`SELECT count(*)::int AS taken FROM reships WHERE status = ANY(${tx.array(HOLDS_SLOT)})`;
    const free = Math.max(0, slots - taken);
    if (!free) return [];
    const now = new Date();
    return tx`UPDATE reships SET status = 'review', shipped_at = ${now}, due_at = ${dueFrom(now)},
        ari_state = 'pending', ari_phase = 'processing', ari_error = NULL, ari_next_at = NULL,
        airtable_dirty = true, updated_at = now()
      WHERE id IN (SELECT id FROM reships WHERE status = 'queued' ORDER BY queued_at, id LIMIT ${free} FOR UPDATE)
      RETURNING id`;
  });
  if (moved.length) console.log(`slots: ${moved.map((r) => r.id).join(", ")} moved into review`);
  return moved.length;
}

// Any owner's reship: staff and worker code only.
export async function getReship(id) {
  const [row] = await sql`SELECT * FROM reships WHERE id = ${id}`;
  return row || null;
}
// The signed-in user's reship. A missing sub matches nothing, never every row.
export async function ownReship(id, sub) {
  if (typeof sub !== "string" || !sub) return null;
  const [row] = await sql`SELECT * FROM reships WHERE id = ${id} AND user_sub = ${sub}`;
  return row || null;
}

// What the browser sees. Personal data and Airtable/Ari internals stay out.
const PHASES = {
  processing: "Collecting your work",
  fraud_review: "Being checked",
  review: "Waiting for a reviewer",
  under_review: "A reviewer is on it",
  second_pass: "Being double-checked",
};
export function toReship(r, state = null) {
  const ms = (d) => (d ? new Date(d).getTime() : null);
  return {
    id: r.id,
    program: r.program,
    project: r.project,
    projectUrl: r.project_url,
    hours: r.hours,
    value: r.hours * 5,
    wish: r.wish,
    wishUrl: r.wish_url,
    status: r.status,
    phase: r.status === "review" ? PHASES[r.ari_phase] || PHASES.review : null,
    createdAt: ms(r.created_at),
    queuedAt: ms(r.queued_at),
    shippedAt: ms(r.shipped_at),
    submittedAt: ms(r.shipped_at || r.created_at),
    dueAt: ms(r.due_at),
    reviewedAt: ms(r.reviewed_at),
    fulfilledAt: ms(r.fulfilled_at),
    position: r.status === "queued" && state ? state.positions.get(r.id) || null : null,
    codeUrl: r.code_url,
    playableUrl: r.playable_url,
    description: r.description,
    screenshot: r.screenshot ? `/media/${r.screenshot}` : null,
    hackatimeProjects: r.hackatime_projects || [],
    trackedHours: r.tracked_seconds == null ? null : Math.round(r.tracked_seconds / 360) / 10,
    approvedHours: r.approved_hours,
    approvedValue: r.approved_hours == null ? null : Math.round(r.approved_hours * 5 * 100) / 100,
    note: r.review?.note_to_maker || null,
  };
}

export async function markDirty(id) {
  await sql`UPDATE reships SET airtable_dirty = true, updated_at = now() WHERE id = ${id}`;
}
