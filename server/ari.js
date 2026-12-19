// Ari (ari.hackclub.com) reviews every shipped reship. Reship sends ships
// with @hackclub/ari, polls their phase, and takes the result from Ari's
// signed webhooks: approved hours and the justification fields that the
// Unified YSWS submission needs.
import { Ari, AriApiError } from "@hackclub/ari";
import { sql } from "./db.js";
import { unlockIdentity } from "./crypto.js";
import { fillSlots } from "./reships.js";

const env = process.env;
const PUBLIC_URL = (env.PUBLIC_URL || "").replace(/\/$/, "");
export const ariReady = () => !!(env.ARI_PROGRAM_ID && env.ARI_SIGNING_SECRET);
export const ariWebhookReady = () => !!env.ARI_WEBHOOK_SECRET;
let client = null;
const ari = () =>
  (client ??= new Ari({
    programId: env.ARI_PROGRAM_ID,
    signingSecret: env.ARI_SIGNING_SECRET,
    ...(env.ARI_URL && { baseUrl: env.ARI_URL }),
  }));

const BACKOFF = [60, 300, 900, 3600]; // seconds between failed sends
const POLL_EVERY = 5 * 60e3;

// The ship as Ari wants it. `who` is the identity sealed at ship time.
export function shipPayload(r, who, hackatimeId) {
  const maker = {
    email: who.email,
    name: [who.givenName, who.familyName].filter(Boolean).join(" ") || who.name,
    slack_id: who.slackId,
    ...(hackatimeId && { hackatime_id: hackatimeId }),
  };
  return {
    external_id: r.id,
    title: r.project,
    description: r.description,
    maker,
    repo_url: r.code_url,
    demo_url: r.playable_url,
    thumbnail_url: `${PUBLIC_URL}/media/${r.screenshot}`,
    // Ari reads the hours from these Hackatime projects itself. Nothing else
    // carries hours (no maker.program_hours, no tracked hours in meta), so
    // the same time is never counted twice.
    hackatime_projects: r.hackatime_projects || [],
    evidence: ["commits"],
    // A resend after changes or a revert is the same project, not a new one.
    ...(r.ari_id && { is_update: true }),
    meta: {
      reship_id: r.id,
      stuck_in: r.program,
      maker_estimate_hours: r.hours,
      reward: r.wish,
      reward_url: r.wish_url,
      review_link: r.project_url,
    },
  };
}

// Sends reships waiting for Ari. A failure keeps them pending with backoff.
export async function sendPending(limit = 5) {
  if (!ariReady()) return 0;
  const rows = await sql`SELECT r.*, h.hackatime_id FROM reships r LEFT JOIN hackatime h ON h.user_sub = r.user_sub
    WHERE r.ari_state = 'pending' AND (r.ari_next_at IS NULL OR r.ari_next_at <= now())
    ORDER BY r.shipped_at LIMIT ${limit}`;
  let sent = 0;
  for (const r of rows) {
    const who = unlockIdentity(r.identity);
    try {
      if (!who) throw new Error("identity missing or unreadable (DATA_KEY/SESSION_SECRET changed?)");
      let id;
      try {
        ({ id } = await ari().ships.create(shipPayload(r, who, r.hackatime_id)));
      } catch (err) {
        // Already open in Ari (a retry after a lost answer): adopt it.
        if (!(err instanceof AriApiError && err.code === "already_queued")) throw err;
        ({ id } = await ari().ships.status({ external_id: r.id }));
      }
      await sql`UPDATE reships SET ari_id = ${id}, ari_state = 'sent', ari_phase = 'processing', ari_error = NULL,
        ari_next_at = NULL, ari_polled_at = now(), airtable_dirty = true, updated_at = now() WHERE id = ${r.id}`;
      sent++;
    } catch (err) {
      const tries = Math.min(Number(r.ari_error?.match(/^\[(\d+)\]/)?.[1] || 0) + 1, BACKOFF.length);
      const msg = `[${tries}] ${err instanceof AriApiError ? `${err.status} ${err.code}: ` : ""}${err.message}`.slice(0, 500);
      console.error(`ari: send ${r.id} failed:`, msg);
      await sql`UPDATE reships SET ari_error = ${msg}, ari_next_at = now() + make_interval(secs => ${BACKOFF[tries - 1]}) WHERE id = ${r.id}`;
    }
  }
  return sent;
}

export async function withdraw(externalId) {
  try {
    await ari().ships.withdraw(externalId);
  } catch (err) {
    // Nothing open to withdraw is the outcome we wanted.
    if (!(err instanceof AriApiError && (err.code === "not_queued" || err.code === "not_found"))) throw err;
  }
}

// Phase updates between webhooks ("a reviewer is on it").
export async function pollPhases(limit = 5) {
  if (!ariReady()) return;
  const rows = await sql`SELECT id, ari_id FROM reships WHERE status = 'review' AND ari_state = 'sent'
    AND (ari_polled_at IS NULL OR ari_polled_at < ${new Date(Date.now() - POLL_EVERY)}) ORDER BY ari_polled_at NULLS FIRST LIMIT ${limit}`;
  for (const r of rows) {
    try {
      const s = await ari().ships.status(r.ari_id ? { id: r.ari_id } : { external_id: r.id });
      await sql`UPDATE reships SET ari_phase = ${s.phase}, ari_polled_at = now() WHERE id = ${r.id}`;
    } catch (err) {
      await sql`UPDATE reships SET ari_polled_at = now() WHERE id = ${r.id}`;
      console.error(`ari: status ${r.id}:`, err.message);
    }
  }
}

// ---------- Webhooks ----------
const hoursOf = (review) =>
  review?.approved_hours != null ? Number(review.approved_hours) : review?.approved_minutes != null ? Number(review.approved_minutes) / 60 : null;
const keepReview = (e) => ({
  decision: e.decision ?? null,
  note_to_maker: e.review?.note_to_maker || null,
  reviewer: e.review?.reviewer || null,
  approved_minutes: e.review?.approved_minutes ?? null,
  minutes_breakdown: e.review?.minutes_breakdown || null,
  justification: e.review?.justification || null,
  ari_id: e.id,
});

// Applies one verified event. Returns false for events about reships Reship
// doesn't have (deleted since); those are acknowledged and dropped.
async function apply(e) {
  const [r] = await sql`SELECT id, status, review FROM reships WHERE id = ${e.external_id}`;
  if (!r) return false;
  switch (e.event) {
    case "review.approved":
      await sql`UPDATE reships SET status = 'approved', approved_hours = ${hoursOf(e.review)}, review = ${keepReview(e)},
        ari_id = ${e.id}, ari_phase = 'reviewed', reviewed_at = now(), airtable_dirty = true, updated_at = now() WHERE id = ${r.id}`;
      break;
    case "review.changes":
      await sql`UPDATE reships SET status = 'changes', review = ${keepReview(e)}, ari_id = ${e.id}, ari_phase = 'reviewed',
        reviewed_at = now(), airtable_dirty = true, updated_at = now() WHERE id = ${r.id}`;
      break;
    case "review.rejected":
      await sql`UPDATE reships SET status = 'rejected', approved_hours = NULL, review = ${keepReview(e)}, ari_id = ${e.id},
        ari_phase = 'reviewed', reviewed_at = now(), airtable_dirty = true, updated_at = now() WHERE id = ${r.id}`;
      await fillSlots();
      break;
    case "review.reverted":
    case "review.requeued":
      // The earlier result no longer stands: back in review. If it was
      // rejected, it needs a slot again; it queues for one like a new ship.
      if (r.status === "rejected")
        await sql`UPDATE reships SET status = 'queued', queued_at = now(), approved_hours = NULL, review = NULL,
          ari_state = 'sent', ari_phase = 'review', airtable_dirty = true, updated_at = now() WHERE id = ${r.id}`;
      else if (r.status !== "fulfilled")
        await sql`UPDATE reships SET status = 'review', approved_hours = NULL, review = NULL, ari_state = 'sent',
          ari_phase = 'review', airtable_dirty = true, updated_at = now() WHERE id = ${r.id}`;
      else console.warn(`ari: ${e.event} for fulfilled ${r.id}; left as fulfilled, check it by hand`);
      break;
    case "review.fraud": {
      const review = { ...(r.review || {}), fraud: e.fraud ?? e.fraud_check ?? null };
      await sql`UPDATE reships SET review = ${review}, airtable_dirty = true, updated_at = now() WHERE id = ${r.id}`;
      break;
    }
    case "ship.updated": {
      const s = e.ship || {};
      await sql`UPDATE reships SET
        project = coalesce(${s.title ?? null}, project),
        description = coalesce(${s.description ?? null}, description),
        code_url = coalesce(${s.repo_url ?? null}, code_url),
        playable_url = coalesce(${s.demo_url ?? null}, playable_url),
        hackatime_projects = coalesce(${Array.isArray(s.hackatime_projects) ? s.hackatime_projects : null}, hackatime_projects),
        airtable_dirty = true, updated_at = now() WHERE id = ${r.id}`;
      break;
    }
    default:
      console.warn(`ari: unhandled event ${e.event_name || e.event} for ${r.id}`);
  }
  return true;
}

// POST /api/ari/webhook. Verifies the signature on the raw body, then
// applies each delivery once: a repeat delivery_id is acknowledged and
// skipped. Errors return 500 so Ari retries.
export async function handleWebhook(req) {
  if (!ariWebhookReady()) return new Response("Ari webhooks aren't set up", { status: 503 });
  let delivery;
  try {
    delivery = await Ari.webhooks.constructEvent(await req.text(), req.headers, { secret: env.ARI_WEBHOOK_SECRET });
  } catch (err) {
    console.warn("ari webhook rejected:", err.message);
    return new Response("Bad signature", { status: 400 });
  }
  const { delivery_id: id, event } = delivery;
  const [seen] = await sql`SELECT 1 FROM ari_deliveries WHERE delivery_id = ${id}`;
  if (seen) return new Response(null, { status: 204 });
  try {
    if (event.event === "unknown") console.warn("ari: unknown event", event.event_name);
    else await apply(event);
    await sql`INSERT INTO ari_deliveries (delivery_id, event, external_id)
      VALUES (${id}, ${event.event_name || event.event}, ${event.external_id ?? null}) ON CONFLICT DO NOTHING`;
    return new Response(null, { status: 204 });
  } catch (err) {
    console.error("ari webhook failed:", err);
    return new Response("Try again", { status: 500 });
  }
}
