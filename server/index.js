// Reship server: serves the built site, signs people in with Hack Club Auth
// (OpenID Connect, authorization-code flow), stores reships in Postgres, and
// runs the ship pipeline: a slot (or a place in line), review on Ari, and a
// mirror in Reship's Airtable base for the Unified YSWS submission.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { join, normalize } from "node:path";
import { sql, migrate, setSetting } from "./db.js";
import { secret, lockToken, unlockToken, lockIdentity, unlockIdentity } from "./crypto.js";
import { HOLDS_SLOT, fillSlots, getReship, ownReship, reshipId, slotState, toReship } from "./reships.js";
import { ariReady, ariWebhookReady, handleWebhook } from "./ari.js";
import { airtableReady, ensureFields, STATUS_LABELS } from "./airtable.js";
import { enqueue, startWorker, tick } from "./worker.js";

const env = process.env;
const PORT = Number(env.PORT || 8787);
const PUBLIC_URL = (env.PUBLIC_URL || `http://127.0.0.1:${PORT}`).replace(/\/$/, "");
const CLIENT_ID = env.HCA_CLIENT_ID || "";
const CLIENT_SECRET = env.HCA_CLIENT_SECRET || "";
const SCOPES = env.HCA_SCOPES || "openid profile email slack_id verification_status";
// Asked for only when shipping (a second consent), so Reship holds address
// and birthday just for people who ship. Needs an "HQ official" HCA app.
const SHIP_SCOPES = env.HCA_SHIP_SCOPES || "address birthdate";
const DIST = join(import.meta.dir, "..", "dist");
const SECURE = PUBLIC_URL.startsWith("https://");
// Slack IDs or Hack Club Auth subs allowed into /admin, comma-separated.
const ADMINS = new Set((env.RESHIP_ADMINS || "").split(",").map((v) => v.trim()).filter(Boolean));
// The ship consent is trusted for this long before it's asked again.
const IDENTITY_TTL = 24 * 3600e3;
// Program list: the YSWS Programs table of Hack Club's unified Airtable base.
const AIRTABLE_PAT = env.AIRTABLE_PAT || "";
const AIRTABLE_BASE = env.AIRTABLE_BASE || "app3A5kJwYqxMLOgh";
const AIRTABLE_PROGRAMS = env.AIRTABLE_PROGRAMS_TABLE || "tblrGi9RARJy1A0c5";
// Hackatime (OAuth app at hackatime.hackclub.com/oauth/applications, scopes
// "profile read"): every reship is checked against tracked coding time.
const HACKATIME_URL = (env.HACKATIME_URL || "https://hackatime.hackclub.com").replace(/\/$/, "");
const HACKATIME_CLIENT_ID = env.HACKATIME_CLIENT_ID || "";
const HACKATIME_CLIENT_SECRET = env.HACKATIME_CLIENT_SECRET || "";
const hackatimeReady = () => !!(HACKATIME_CLIENT_ID && HACKATIME_CLIENT_SECRET);

await migrate();

// From https://auth.hackclub.com/.well-known/openid-configuration
const HCA = {
  authorize: "https://auth.hackclub.com/oauth/authorize",
  token: "https://auth.hackclub.com/oauth/token",
  userinfo: "https://auth.hackclub.com/oauth/userinfo",
};

const SESSION = "reship_session";
// One cookie per pending sign-in, so two tabs or a double click don't
// clobber each other: reship_state_<first 16 chars of state>.
const STATE_PREFIX = "reship_state_";
const LEGACY_STATE = "reship_oauth_state";
const STATE_TTL = 600; // seconds
const MAX_PENDING = 4;
const SESSION_DAYS = 14;


// ---------- Signed cookies ----------
const b64 = (buf) => Buffer.from(buf).toString("base64url");
const sign = (value) => createHmac("sha256", secret).update(value).digest("base64url");
function seal(data) {
  const body = b64(JSON.stringify(data));
  return `${body}.${sign(body)}`;
}
function unseal(token) {
  if (!token) return null;
  const [body, mac] = token.split(".");
  if (!body || !mac) return null;
  const expected = Buffer.from(sign(body));
  const given = Buffer.from(mac);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const data = JSON.parse(Buffer.from(body, "base64url").toString());
    return data.exp > Date.now() ? data : null;
  } catch {
    return null;
  }
}
function cookies(req) {
  const out = {};
  for (const part of (req.headers.get("cookie") || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function cookie(name, value, maxAge, path = "/") {
  return [
    `${name}=${encodeURIComponent(value)}`,
    `Path=${path}`,
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAge}`,
    SECURE && "Secure",
  ]
    .filter(Boolean)
    .join("; ");
}
const sessionOf = (req) => unseal(cookies(req)[SESSION]);

function redirect(location, headers = {}) {
  return new Response(null, { status: 302, headers: { Location: location, ...headers } });
}
function json(data, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}
const esc = (v) =>
  String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
// Small standalone page for auth outcomes. actions: [{ href, label, primary }]
function page(title, message, status, actions = [{ href: "/", label: "Back to Reship" }], headers = {}) {
  const links = actions
    .map((a) => `<a class="${a.primary ? "btn" : "link"}" href="${esc(a.href)}">${esc(a.label)}</a>`)
    .join("");
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(title)} · Reship</title>
<style>
@font-face{font-family:Manrope;src:url("/assets/manrope-400.ttf") format("truetype");font-weight:400;font-display:swap}
@font-face{font-family:Manrope;src:url("/assets/manrope-800.ttf") format("truetype");font-weight:800;font-display:swap}
*{box-sizing:border-box}
html,body{height:100%}
body{margin:0;min-height:100vh;min-height:100dvh;display:flex;align-items:center;justify-content:center;padding:24px;background:#171715;color:#ece2ca;font:400 16px/1.55 Manrope,system-ui,-apple-system,"Segoe UI",sans-serif;-webkit-font-smoothing:antialiased}
main{width:100%;max-width:440px;text-align:center}
h1{margin:0 0 12px;font-weight:800;font-size:clamp(24px,5vw,30px);line-height:1.15;letter-spacing:-0.01em}
p{margin:0 auto;max-width:36ch;color:rgba(236,226,202,.78)}
.actions{margin-top:28px;display:flex;flex-direction:column;align-items:center;gap:14px}
.btn{display:inline-block;min-width:200px;padding:13px 22px;border-radius:8px;background:#f25320;color:#171715;font-weight:800;text-decoration:none}
.btn:hover{background:#ff6a3a}
.link{color:#ece2ca;text-decoration:underline;text-decoration-color:rgba(236,226,202,.4);text-underline-offset:3px}
.link:hover{text-decoration-color:#ece2ca}
a:focus-visible{outline:2px solid #f25320;outline-offset:3px}
</style>
</head>
<body>
<main>
<h1>${esc(title)}</h1>
<p>${esc(message)}</p>
<div class="actions">${links}</div>
</main>
</body>
</html>`;
  return new Response(html, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", ...headers },
  });
}

// ---------- Hack Club Auth ----------
const PUBLIC_ORIGIN = new URL(PUBLIC_URL);
const safePath = (next) => (next && /^\/(?!\/)[\w\-/?=&.]*$/.test(next) ? next : "/dashboard");
const retryLink = (next) => `/auth/login?next=${encodeURIComponent(next)}`;

// Is the browser already on PUBLIC_URL's host? Only say yes when we know it:
// - X-Forwarded-Host from a proxy that sets it, else the Host header (direct
//   or a Host-preserving proxy, as in production);
// - a same-origin navigation (Sec-Fetch-Site) whose Referer is on PUBLIC_URL.
// Vite's dev proxy rewrites Host to the Bun server (string shorthand means
// changeOrigin: true) and adds no X-Forwarded-Host, so in dev a typed or
// cross-site /auth/login takes one extra hop. That's cheap and always safe.
function onPublicHost(req) {
  const want = PUBLIC_ORIGIN.host;
  const fwd = req.headers.get("x-forwarded-host");
  const host = ((fwd && fwd.split(",")[0].trim()) || req.headers.get("host") || "").toLowerCase();
  if (host === want) return true;
  if (req.headers.get("sec-fetch-site") === "same-origin") {
    try {
      return new URL(req.headers.get("referer") || "").host === want;
    } catch {}
  }
  return false;
}

// Pending sign-ins from the cookies: [{ name, state, next, exp }], newest first.
function pendingStates(req) {
  return Object.entries(cookies(req))
    .filter(([name]) => name.startsWith(STATE_PREFIX))
    .map(([name, value]) => ({ name, ...unseal(value) }))
    .filter((p) => typeof p.state === "string" && p.exp)
    .sort((a, b) => b.exp - a.exp);
}
const clearCookie = (name) => cookie(name, "", 0, "/auth");

function login(req) {
  if (!CLIENT_ID || !CLIENT_SECRET)
    return page("Sign-in isn't set up yet", "Hack Club Auth credentials are missing on this server (HCA_CLIENT_ID and HCA_CLIENT_SECRET).", 503);
  const reqUrl = new URL(req.url);
  const next = safePath(reqUrl.searchParams.get("next"));
  // consent=ship also asks for address and birthday (see SHIP_SCOPES).
  const ship = reqUrl.searchParams.get("consent") === "ship";

  // The state cookie must live on the host Hack Club Auth sends people back to
  // (PUBLIC_URL). If the browser came in on another name for this server
  // (localhost vs 127.0.0.1), hop over once first. `hop=1` stops any loop, e.g.
  // behind a proxy that rewrites Host.
  if (!onPublicHost(req) && !reqUrl.searchParams.has("hop")) {
    const there = new URL("/auth/login", PUBLIC_ORIGIN);
    there.searchParams.set("next", next);
    there.searchParams.set("hop", "1");
    if (ship) there.searchParams.set("consent", "ship");
    return redirect(there.href, { "Cache-Control": "no-store" });
  }

  const state = randomBytes(24).toString("base64url");
  const url = new URL(HCA.authorize);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: `${PUBLIC_URL}/auth/callback`,
    scope: ship ? `${SCOPES} ${SHIP_SCOPES}` : SCOPES,
    state,
  });
  const headers = new Headers({ Location: url.href, "Cache-Control": "no-store" });
  // Keep at most MAX_PENDING sign-ins in flight: drop the oldest.
  for (const old of pendingStates(req).slice(MAX_PENDING - 1)) headers.append("Set-Cookie", clearCookie(old.name));
  const exp = Date.now() + STATE_TTL * 1000;
  headers.append("Set-Cookie", cookie(STATE_PREFIX + state.slice(0, 16), seal({ state, next, exp, ship }), STATE_TTL, "/auth"));
  return new Response(null, { status: 302, headers });
}

async function callback(req) {
  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state") || "";
  const pending = pendingStates(req);
  const match = state && pending.find((p) => p.state === state);
  const next = safePath(match ? match.next : pending[0]?.next);
  const again = [
    { href: retryLink(next), label: "Sign in again", primary: true },
    { href: "/", label: "Back to Reship" },
  ];
  // Clear the state we used, plus the pre-multi-state cookie if it's lying around.
  const cleanup = { "Set-Cookie": match ? clearCookie(match.name) : cookie(LEGACY_STATE, "", 0) };

  const error = url.searchParams.get("error");
  if (error) {
    const denied = error === "access_denied";
    console.warn("Hack Club Auth returned error:", error);
    return page(
      denied ? "Sign-in cancelled" : "Sign-in didn't finish",
      denied
        ? "You didn't allow Reship to use your Hack Club account, so you're not signed in."
        : "Hack Club Auth couldn't complete the sign-in. Try again in a moment.",
      400,
      again,
      cleanup,
    );
  }
  if (!code || !match)
    return page(
      "Sign-in expired",
      "This sign-in took too long or was started in another browser. Start it again and it'll go through.",
      400,
      again,
      cleanup,
    );

  const tokenRes = await fetch(HCA.token, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: `${PUBLIC_URL}/auth/callback`,
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
    }),
  });
  if (!tokenRes.ok) {
    console.error("token exchange failed", tokenRes.status, await tokenRes.text());
    return page("Sign-in failed", "Hack Club Auth rejected the sign-in. Try again in a moment.", 502, again, cleanup);
  }
  const { access_token } = await tokenRes.json();
  const infoRes = await fetch(HCA.userinfo, { headers: { Authorization: `Bearer ${access_token}` } });
  if (!infoRes.ok) {
    console.error("userinfo failed", infoRes.status, await infoRes.text());
    return page("Sign-in failed", "Couldn't read your Hack Club profile. Try again in a moment.", 502, again, cleanup);
  }
  const info = await infoRes.json();
  if (!info.sub) return page("Sign-in failed", "Hack Club Auth didn't say who you are. Try again in a moment.", 502, again, cleanup);
  const user = {
    sub: info.sub,
    name: info.name || info.nickname || [info.given_name, info.family_name].filter(Boolean).join(" ") || "Hack Clubber",
    nickname: info.nickname || null,
    email: info.email || null,
    slackId: info.slack_id || null,
    verification: info.verification_status || null,
    yswsEligible: info.ysws_eligible ?? null,
    exp: Date.now() + SESSION_DAYS * 864e5,
  };
  await sql`INSERT INTO users (sub, name, nickname, email, slack_id, verification, ysws_eligible)
    VALUES (${user.sub}, ${user.name}, ${user.nickname}, ${user.email}, ${user.slackId}, ${user.verification}, ${user.yswsEligible})
    ON CONFLICT (sub) DO UPDATE SET name = excluded.name, nickname = excluded.nickname, email = excluded.email,
      slack_id = excluded.slack_id, verification = excluded.verification, ysws_eligible = excluded.ysws_eligible, updated_at = now()`;
  // The ship consent: keep what the Unified YSWS submission needs, sealed.
  if (match.ship) {
    const [line1, ...rest] = String(info.address?.street_address || "").split("\n");
    const identity = {
      givenName: info.given_name || null,
      familyName: info.family_name || null,
      name: user.name,
      email: user.email,
      slackId: user.slackId,
      birthdate: info.birthdate || null,
      address: info.address
        ? {
            line1: line1 || null,
            line2: rest.join(", ") || null,
            city: info.address.locality || null,
            region: info.address.region || null,
            postalCode: info.address.postal_code || null,
            country: info.address.country || null,
          }
        : null,
      verification: user.verification,
      yswsEligible: user.yswsEligible,
    };
    await sql`UPDATE users SET identity = ${lockIdentity(identity)}, identity_at = now() WHERE sub = ${user.sub}`;
  }
  const headers = new Headers({ Location: next });
  headers.append("Set-Cookie", cleanup["Set-Cookie"]);
  headers.append("Set-Cookie", cookie(SESSION, seal(user), SESSION_DAYS * 86400));
  return new Response(null, { status: 302, headers });
}

// ---------- Reships ----------
const httpUrl = (v) => {
  try {
    const u = new URL(String(v).trim());
    return (u.protocol === "https:" || u.protocol === "http:") && u.href.length <= 500 ? u.href : null;
  } catch {
    return null;
  }
};
const text = (v, max) => (typeof v === "string" && v.trim() && v.trim().length <= max ? v.trim() : null);
const wantedProjects = (body) =>
  Array.isArray(body?.hackatimeProjects)
    ? [...new Set(body.hackatimeProjects.filter((n) => typeof n === "string" && n && n.length <= 200))].slice(0, 50)
    : [];
// Cookies are SameSite=Lax; also refuse cross-origin writes outright.
const crossOrigin = (req) => {
  const origin = req.headers.get("origin");
  return origin && origin !== PUBLIC_ORIGIN.origin;
};
async function body(req) {
  try {
    return await req.json();
  } catch {
    return null;
  }
}
async function reshipsOf(sub) {
  const [rows, state] = await Promise.all([sql`SELECT * FROM reships WHERE user_sub = ${sub} ORDER BY created_at DESC`, slotState()]);
  return rows.map((r) => toReship(r, state));
}
const one = async (id) => toReship(await getReship(id), await slotState());

// The hours typed are an estimate; what Hackatime tracked on the chosen
// projects is recorded next to it for review. Looked up here, never trusted
// from the browser.
async function pickTracked(user, wanted) {
  const tracked = await hackatimeProjects(user);
  if (tracked.error) return tracked;
  const picked = tracked.projects.filter((p) => wanted.includes(p.name));
  if (!picked.length) return { error: "Pick at least one of your Hackatime projects.", status: 422 };
  return { names: picked.map((p) => p.name), seconds: picked.reduce((t, p) => t + p.seconds, 0) };
}
async function linkHackatime(req, user, id) {
  if (crossOrigin(req)) return json({ error: "Bad origin" }, 403);
  const r = await ownReship(id, user.sub);
  if (!r) return json({ error: "No such reship." }, 404);
  if (!["draft", "queued", "changes"].includes(r.status))
    return json({ error: "Hackatime can’t be changed while this reship is in review." }, 409);
  const b = await body(req);
  if (!b) return json({ error: "Expected JSON." }, 400);
  const wanted = wantedProjects(b);
  if (!wanted.length) return json({ error: "Pick at least one Hackatime project.", fields: ["hackatime"] }, 422);
  const picked = await pickTracked(user, wanted);
  if (picked.error) return json({ error: picked.error, fields: ["hackatime"] }, picked.status);
  await sql`UPDATE reships SET hackatime_projects = ${picked.names}, tracked_seconds = ${picked.seconds},
    airtable_dirty = true, updated_at = now() WHERE id = ${id} AND user_sub = ${user.sub}`;
  return json({ reship: await one(id) });
}

// Cancel. Drafts and the line just go. A reship in review is withdrawn from
// Ari and taken off Airtable first. Approved and fulfilled ones stay on
// record, since the review is done and the reward is owed or sent.
async function deleteReship(req, user, id) {
  if (crossOrigin(req)) return json({ error: "Bad origin" }, 403);
  const r = await ownReship(id, user.sub);
  if (!r) return json({ error: "No such reship." }, 404);
  if (r.status === "approved" || r.status === "fulfilled")
    return json({ error: r.status === "approved" ? "Approved reships can’t be cancelled: your reward is on its way." : "Fulfilled reships can’t be cancelled." }, 409);
  await sql.begin(async (tx) => {
    if (r.ari_state) await tx`INSERT INTO outbox (kind, payload) VALUES ('ari_withdraw', ${{ externalId: r.id }})`;
    if (r.airtable_id) await tx`INSERT INTO outbox (kind, payload) VALUES ('airtable_delete', ${{ recordId: r.airtable_id }})`;
    await tx`DELETE FROM reships WHERE id = ${id} AND user_sub = ${user.sub}`;
  });
  if (HOLDS_SLOT.includes(r.status)) await fillSlots();
  return json({ deleted: id });
}

// Onboarding saves a draft: nothing is sent anywhere until it ships.
async function createReship(req, user) {
  if (crossOrigin(req)) return json({ error: "Bad origin" }, 403);
  const b = await body(req);
  if (!b) return json({ error: "Expected JSON." }, 400);
  const hours = Number(b.hours);
  const fields = {
    program: text(b.program, 80),
    project: text(b.project, 120),
    projectUrl: httpUrl(b.projectUrl),
    wish: text(b.wish, 200),
  };
  const missing = Object.entries(fields).filter(([, v]) => !v).map(([k]) => k);
  if (!(hours >= 0.25 && hours <= 1000 && Number.isInteger(hours * 4))) missing.push("hours");
  const wishUrl = b.wishUrl ? httpUrl(b.wishUrl) : null;
  if (b.wishUrl && !wishUrl) missing.push("wishUrl");
  if (missing.length) return json({ error: "Some fields need another look.", fields: missing }, 422);
  // Hackatime can be linked now or later (POST /api/reships/:id/hackatime).
  let picked = null;
  if (wantedProjects(b).length) {
    picked = await pickTracked(user, wantedProjects(b));
    if (picked.error) return json({ error: picked.error, fields: ["hackatime"] }, picked.status);
  }
  const [{ n }] = await sql`SELECT count(*)::int AS n FROM reships WHERE user_sub = ${user.sub} AND status = 'draft'`;
  if (n >= 10) return json({ error: "You have 10 unshipped reships already. Ship or cancel one first." }, 429);
  const id = reshipId();
  await sql`INSERT INTO reships ${sql({
    id,
    user_sub: user.sub,
    program: fields.program,
    project: fields.project,
    project_url: fields.projectUrl,
    hours,
    wish: fields.wish,
    wish_url: wishUrl,
    hackatime_projects: picked ? picked.names : [],
    tracked_seconds: picked ? picked.seconds : null,
  })}`;
  return json({ reship: await one(id) }, 201);
}

// ---------- Identity (ship-time consent) ----------
// What the Unified YSWS submission needs from Hack Club Auth, and what's
// missing. The person sees their own details to confirm them.
async function identityOf(sub) {
  const [u] = await sql`SELECT identity, identity_at FROM users WHERE sub = ${sub}`;
  const who = u && unlockIdentity(u.identity);
  if (!who) return { identity: null, fresh: false, missing: [] };
  const a = who.address || {};
  const missing = [
    !who.email && "email",
    !(who.givenName && who.familyName) && "name",
    !who.slackId && "slack",
    !who.birthdate && "birthday",
    !(a.line1 && a.city && a.country && a.postalCode) && "address",
  ].filter(Boolean);
  // Unified needs a real first and last name. Preferred names are fine; a
  // last name that is only an initial gets flagged there, so stop it here.
  const nameIssue = !missing.includes("name") ? nameProblem(who.givenName, who.familyName) : null;
  const blocked =
    who.yswsEligible === false || who.verification === "ineligible"
      ? "ineligible"
      : who.verification !== "verified"
        ? "unverified"
        : null;
  return { identity: who, fresh: Date.now() - new Date(u.identity_at).getTime() < IDENTITY_TTL, missing, blocked, nameIssue };
}
const NAME = /^[\p{L}\p{M}][\p{L}\p{M}'’ .-]*$/u;
function nameProblem(given, family) {
  const g = given.trim();
  const f = family.trim();
  if (!NAME.test(g) || !NAME.test(f) || g.length > 60 || f.length > 60) return "invalid";
  // "M", "M.", "M J" and the like.
  if (f.replace(/[\s.]/g, "").length < 2) return "initial";
  return null;
}

// ---------- Screenshots ----------
// Stored in Postgres and served from /media/<id> under an unguessable id, so
// Ari and Airtable can fetch them. Images only: PNG, JPEG or WebP, no GIF.
const MAX_SHOT = 5 * 1024 * 1024;
function sniff(buf) {
  if (buf.length > 8 && buf[0] === 0x89 && buf.toString("latin1", 1, 4) === "PNG") return "image/png";
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.length > 12 && buf.toString("latin1", 0, 4) === "RIFF" && buf.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  return null;
}
async function uploadScreenshot(req, user) {
  if (crossOrigin(req)) return json({ error: "Bad origin" }, 403);
  if (Number(req.headers.get("content-length") || 0) > MAX_SHOT) return json({ error: "That image is over 5 MB." }, 413);
  const buf = Buffer.from(await req.arrayBuffer());
  if (buf.length > MAX_SHOT) return json({ error: "That image is over 5 MB." }, 413);
  const mime = sniff(buf);
  if (!mime) return json({ error: "Use a PNG, JPEG or WebP screenshot (not a GIF or video)." }, 415);
  const [{ n }] = await sql`SELECT count(*)::int AS n FROM screenshots WHERE user_sub = ${user.sub} AND created_at > now() - interval '1 day'`;
  if (n >= 30) return json({ error: "That’s a lot of screenshots today. Try again tomorrow." }, 429);
  const id = randomBytes(18).toString("base64url");
  await sql`INSERT INTO screenshots (id, user_sub, mime, bytes) VALUES (${id}, ${user.sub}, ${mime}, ${buf})`;
  return json({ id, url: `/media/${id}` }, 201);
}
async function media(id) {
  const [row] = /^[\w-]{24}$/.test(id) ? await sql`SELECT mime, bytes FROM screenshots WHERE id = ${id}` : [];
  if (!row) return new Response("Not found", { status: 404 });
  return new Response(row.bytes, {
    headers: { "Content-Type": row.mime, "Cache-Control": "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" },
  });
}

// ---------- Shipping ----------
// Ships a draft (or a reship Ari sent back for changes). Needs a fresh ship
// consent, linked Hackatime projects, and the Unified YSWS fields. A ship takes
// a free slot, or joins the line.
async function shipReship(req, user, id) {
  if (crossOrigin(req)) return json({ error: "Bad origin" }, 403);
  const r = await ownReship(id, user.sub);
  if (!r) return json({ error: "No such reship." }, 404);
  if (r.status !== "draft" && r.status !== "changes") return json({ error: "This reship has already shipped." }, 409);
  const b = await body(req);
  if (!b) return json({ error: "Expected JSON." }, 400);

  const who = await identityOf(user.sub);
  if (!who.identity || !who.fresh) return json({ error: "Confirm your details with Hack Club first.", code: "consent" }, 409);
  if (who.blocked)
    return json(
      {
        error:
          who.blocked === "ineligible"
            ? "Hack Club Auth says your account isn’t eligible for YSWS programs."
            : "Finish verifying your identity on Hack Club Auth first.",
        code: who.blocked,
      },
      409,
    );
  if (who.missing.length) return json({ error: "Some details are missing from your Hack Club account.", code: "missing", missing: who.missing }, 409);
  if (who.nameIssue)
    return json(
      {
        error:
          who.nameIssue === "initial"
            ? "Your last name on Hack Club Auth is only an initial. The YSWS database needs your full last name."
            : "Your name on Hack Club Auth doesn’t look like a real name. The YSWS database needs your real first and last name.",
        code: "name",
        nameIssue: who.nameIssue,
      },
      409,
    );

  const fields = {
    codeUrl: httpUrl(b.codeUrl),
    playableUrl: httpUrl(b.playableUrl),
    description: text(b.description, 2000),
    screenshot: typeof b.screenshot === "string" && /^[\w-]{24}$/.test(b.screenshot) ? b.screenshot : null,
  };
  const missing = Object.entries(fields).filter(([, v]) => !v).map(([k]) => k);
  if (fields.screenshot) {
    const [shot] = await sql`SELECT 1 FROM screenshots WHERE id = ${fields.screenshot} AND user_sub = ${user.sub}`;
    if (!shot) missing.push("screenshot");
  }
  if (missing.length) return json({ error: "Some fields need another look.", fields: missing }, 422);
  if (!r.hackatime_projects?.length) return json({ error: "Link your Hackatime projects first.", code: "hackatime" }, 409);
  // Tracked time as of shipping.
  const picked = await pickTracked(user, r.hackatime_projects);
  if (picked.error) return json({ error: picked.error, code: "hackatime" }, picked.status);
  // The same Hackatime project on two shipped reships would count its hours twice.
  const others = await sql`SELECT id, project, hackatime_projects FROM reships
    WHERE user_sub = ${user.sub} AND id <> ${id} AND status NOT IN ('draft', 'rejected')`;
  const taken = new Map(others.flatMap((o) => (o.hackatime_projects || []).map((n) => [n, o])));
  const clash = picked.names.filter((n) => taken.has(n));
  if (clash.length) {
    const o = taken.get(clash[0]);
    return json(
      {
        error: `${clash.join(", ")} already counts toward “${o.project}” (${o.id}). Each Hackatime project can only count once.`,
        code: "hackatime-taken",
        fields: ["hackatime"],
      },
      409,
    );
  }

  const sealed = lockIdentity(who.identity);
  const resend = r.status === "changes";
  // From changes it keeps its slot and goes back to Ari as a new version with
  // a fresh 7 days; a draft joins the line and takes a slot if one is free.
  await sql`UPDATE reships SET code_url = ${fields.codeUrl}, playable_url = ${fields.playableUrl},
    description = ${fields.description}, screenshot = ${fields.screenshot}, identity = ${sealed},
    hackatime_projects = ${picked.names}, tracked_seconds = ${picked.seconds}, airtable_dirty = true, updated_at = now(),
    status = ${resend ? "review" : "queued"},
    queued_at = CASE WHEN ${resend} THEN queued_at ELSE now() END,
    shipped_at = CASE WHEN ${resend} THEN now() ELSE shipped_at END,
    due_at = CASE WHEN ${resend} THEN now() + interval '7 days' ELSE due_at END,
    ari_state = CASE WHEN ${resend} THEN 'pending' ELSE ari_state END,
    ari_phase = CASE WHEN ${resend} THEN 'processing' ELSE ari_phase END,
    ari_error = NULL, ari_next_at = NULL, approved_hours = NULL
    WHERE id = ${id} AND status = ${r.status}`;
  if (!resend) await fillSlots();
  tick(); // send it now rather than at the next tick
  return json({ reship: await one(id) });
}

// ---------- Hackatime ----------
// Connect: /auth/hackatime (signed in) -> Hackatime consent (PKCE) ->
// /auth/hackatime/callback, which checks the account and stores the token.
// Never calls /api/v1/authenticated/api_keys: that hands out a key that can
// write heartbeats.
const HT_PREFIX = "reship_ht_";
function htPending(req) {
  return Object.entries(cookies(req))
    .filter(([name]) => name.startsWith(HT_PREFIX))
    .map(([name, value]) => ({ name, ...unseal(value) }))
    .filter((p) => typeof p.state === "string" && p.exp)
    .sort((a, b) => b.exp - a.exp);
}

function hackatimeConnect(req) {
  const reqUrl = new URL(req.url);
  const next = safePath(reqUrl.searchParams.get("next"));
  if (!hackatimeReady())
    return page("Hackatime isn't set up yet", "This server is missing its Hackatime app (HACKATIME_CLIENT_ID and HACKATIME_CLIENT_SECRET).", 503, [
      { href: next, label: "Back to Reship" },
    ]);
  // next is already a plain safe path, so it nests unencoded (safePath
  // refuses "%", which would drop it after sign-in).
  const here = `/auth/hackatime?next=${next}`;
  if (!sessionOf(req)) return redirect(retryLink(here), { "Cache-Control": "no-store" });
  if (!onPublicHost(req) && !reqUrl.searchParams.has("hop")) {
    const there = new URL("/auth/hackatime", PUBLIC_ORIGIN);
    there.searchParams.set("next", next);
    there.searchParams.set("hop", "1");
    return redirect(there.href, { "Cache-Control": "no-store" });
  }
  const state = randomBytes(24).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const url = new URL(`${HACKATIME_URL}/oauth/authorize`);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: HACKATIME_CLIENT_ID,
    redirect_uri: `${PUBLIC_URL}/auth/hackatime/callback`,
    scope: "profile read",
    state,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  });
  const headers = new Headers({ Location: url.href, "Cache-Control": "no-store" });
  for (const old of htPending(req).slice(MAX_PENDING - 1)) headers.append("Set-Cookie", clearCookie(old.name));
  const exp = Date.now() + STATE_TTL * 1000;
  headers.append("Set-Cookie", cookie(HT_PREFIX + state.slice(0, 16), seal({ state, verifier, next, exp }), STATE_TTL, "/auth"));
  return new Response(null, { status: 302, headers });
}

async function hackatimeCallback(req) {
  const url = new URL(req.url);
  const state = url.searchParams.get("state") || "";
  const pending = htPending(req);
  const match = state && pending.find((p) => p.state === state);
  const next = safePath(match ? match.next : pending[0]?.next);
  const again = [
    { href: `/auth/hackatime?next=${encodeURIComponent(next)}`, label: "Connect again", primary: true },
    { href: next, label: "Back to Reship" },
  ];
  const cleanup = match ? { "Set-Cookie": clearCookie(match.name) } : {};
  const fail = (title, message, status = 400) => page(title, message, status, again, cleanup);

  const user = sessionOf(req);
  if (!user) return redirect(retryLink(`/auth/hackatime?next=${next}`), cleanup);
  const error = url.searchParams.get("error");
  if (error)
    return error === "access_denied"
      ? fail("Hackatime not connected", "You didn't allow Reship to read your Hackatime, so it isn't connected. Reship needs it to check your hours.")
      : fail("Hackatime didn't connect", "Hackatime couldn't finish connecting. Try again in a moment.");
  const code = url.searchParams.get("code");
  if (!code || !match)
    return fail("Connection expired", "This took too long or was started in another browser. Start it again and it'll go through.");

  let token;
  try {
    const res = await fetch(`${HACKATIME_URL}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: `${PUBLIC_URL}/auth/hackatime/callback`,
        client_id: HACKATIME_CLIENT_ID,
        client_secret: HACKATIME_CLIENT_SECRET,
        code_verifier: match.verifier,
      }),
    });
    if (!res.ok) throw new Error(`token ${res.status}`);
    token = (await res.json()).access_token;
    if (!token) throw new Error("no access_token");
  } catch (err) {
    console.error("hackatime token:", err.message);
    return fail("Hackatime didn't connect", "Hackatime rejected the connection. Try again in a moment.", 502);
  }
  const me = await hackatime(token, "/api/v1/authenticated/me");
  if (!me.ok) {
    if (me.status === 401 || me.status === 403)
      return fail("Hackatime can't be used", "Hackatime isn't sharing data for this account. If you think that's wrong, ask in #hackatime-help on Slack.", 403);
    return fail("Hackatime didn't connect", "Couldn't read your Hackatime profile. Try again in a moment.", 502);
  }
  // Both sides know the Slack ID: they have to be the same person.
  if (user.slackId && me.data.slack_id && me.data.slack_id !== user.slackId)
    return fail(
      "That's a different Hackatime account",
      "The Hackatime account you approved belongs to another Slack user than your Hack Club account. Sign in to Hackatime as yourself and connect again.",
      403,
    );
  const trust = me.data.trust_factor?.trust_level || null;
  if (trust === "red")
    return fail("Hackatime can't be used", "Hackatime has flagged this account, so Reship can't use its hours. Ask in #hackatime-help on Slack.", 403);
  const conn = {
    user_sub: user.sub,
    token: lockToken(token),
    hackatime_id: me.data.id == null ? null : String(me.data.id),
    slack_id: me.data.slack_id || null,
    trust_level: trust,
  };
  await sql`INSERT INTO hackatime ${sql(conn)} ON CONFLICT (user_sub) DO UPDATE SET token = excluded.token,
    hackatime_id = excluded.hackatime_id, slack_id = excluded.slack_id, trust_level = excluded.trust_level, connected_at = now()`;
  const headers = new Headers({ Location: next, "Cache-Control": "no-store" });
  if (cleanup["Set-Cookie"]) headers.append("Set-Cookie", cleanup["Set-Cookie"]);
  return new Response(null, { status: 302, headers });
}

async function hackatime(token, path) {
  try {
    const res = await fetch(HACKATIME_URL + path, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(10e3),
    });
    return { ok: res.ok, status: res.status, data: res.ok ? await res.json() : null };
  } catch (err) {
    console.error("hackatime", path, err.message);
    return { ok: false, status: 0, data: null };
  }
}

// The user's Hackatime projects, all time: { projects } or { error, status }.
async function hackatimeProjects(user) {
  if (!hackatimeReady()) return { error: "Hackatime isn't set up on this server yet.", status: 503, code: "unconfigured" };
  const [row] = await sql`SELECT * FROM hackatime WHERE user_sub = ${user.sub}`;
  const token = row && unlockToken(row.token);
  if (!token) return { error: "Connect Hackatime first.", status: 409, code: "disconnected" };
  const res = await hackatime(token, "/api/v1/authenticated/projects?include_archived=true");
  if (res.status === 401 || res.status === 403) {
    // Revoked, or the account can no longer share data: connect again.
    await sql`DELETE FROM hackatime WHERE user_sub = ${user.sub}`;
    return { error: "Hackatime stopped sharing your data. Connect it again.", status: 409, code: "disconnected" };
  }
  if (!res.ok || !Array.isArray(res.data?.projects))
    return { error: "Couldn't reach Hackatime. Try again in a moment.", status: 502, code: "unreachable" };
  const projects = res.data.projects
    .filter((p) => p && typeof p.name === "string" && p.name && Number(p.total_seconds) > 0)
    .map((p) => ({
      name: p.name,
      seconds: Math.round(Number(p.total_seconds)),
      lastHeartbeat: p.most_recent_heartbeat || null,
      archived: !!p.archived,
    }))
    .sort((a, b) => String(b.lastHeartbeat || "").localeCompare(String(a.lastHeartbeat || "")) || b.seconds - a.seconds);
  return { projects, trust: row.trust_level };
}

// ---------- Static files ----------
async function serveFile(path, fallback = null) {
  const resolved = normalize(join(DIST, path));
  if (!resolved.startsWith(DIST)) return new Response("Not found", { status: 404 });
  const file = Bun.file(resolved);
  if (await file.exists()) {
    const immutable = path.startsWith("/assets/") && /-[\w-]{8,}\.\w+$/.test(path);
    return new Response(file, {
      headers: { "Cache-Control": immutable ? "public, max-age=31536000, immutable" : "no-cache" },
    });
  }
  return fallback ? serveFile(fallback) : new Response("Not found", { status: 404 });
}

// ---------- Programs (Airtable) ----------
// Only these non-personal fields are ever requested; the base also holds
// participant records, which this server must never read.
const PROGRAM_FIELDS = {
  name: "Name",
  icon: "Icon – CDN Link",
  url: "Website URL",
  start: "Start Date",
  end: "End Date",
  unlisted: "Unlisted",
  weighted: "Weighted–Total",
};

// Airtable allows this token 1 request a second, and locks it out for 30 s
// after a 429. Every call goes through airtableFetch, one at a time, spaced
// out, and waits out a lockout instead of making it longer.
const AIRTABLE_GAP = 1100; // ms between request starts
let airtableNext = 0; // earliest time the next request may start
let airtableQueue = Promise.resolve();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function airtableFetch(url) {
  const run = airtableQueue.then(async () => {
    const wait = airtableNext - Date.now();
    if (wait > 0) await sleep(wait);
    airtableNext = Date.now() + AIRTABLE_GAP;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${AIRTABLE_PAT}` },
      signal: AbortSignal.timeout(15e3),
    });
    if (res.status === 429)
      airtableNext = Date.now() + Math.max(30, Number(res.headers.get("retry-after")) || 0) * 1000;
    return res;
  });
  airtableQueue = run.catch(() => {});
  return run;
}

async function fetchPrograms() {
  const records = [];
  let offset = "";
  do {
    const url = new URL(`https://api.airtable.com/v0/${AIRTABLE_BASE}/${AIRTABLE_PROGRAMS}`);
    url.searchParams.set("pageSize", "100");
    for (const f of Object.values(PROGRAM_FIELDS)) url.searchParams.append("fields[]", f);
    if (offset) url.searchParams.set("offset", offset);
    const res = await airtableFetch(url);
    if (!res.ok) throw new Error(`Airtable ${res.status}`);
    const data = await res.json();
    records.push(...data.records);
    offset = data.offset || "";
  } while (offset);

  const date = (v) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);
  const seen = new Set();
  return records
    .map(({ fields: f }) => ({
      name: String(f[PROGRAM_FIELDS.name] || "").trim(),
      icon: httpUrl(f[PROGRAM_FIELDS.icon]) || null,
      url: httpUrl(f[PROGRAM_FIELDS.url]) || null,
      unlisted: !!f[PROGRAM_FIELDS.unlisted],
      start: date(f[PROGRAM_FIELDS.start]),
      end: date(f[PROGRAM_FIELDS.end]),
      weighted: Math.round((Number(f[PROGRAM_FIELDS.weighted]) || 0) * 100) / 100,
    }))
    .filter((p) => p.name && p.name.length <= 80 && !p.unlisted && !seen.has(p.name.toLowerCase()) && seen.add(p.name.toLowerCase()))
    // Weighted project count, all time: the programs people ship to most.
    .sort((a, b) => b.weighted - a.weighted || a.name.localeCompare(b.name))
    .map(({ unlisted, ...p }) => p);
}

// The list lives in memory and in Postgres (so a restart or deploy serves it
// at once) and is refreshed in the background every 15 minutes. Visitors
// never wait on Airtable, except on a first boot with nothing stored yet.
// Bump the key when the stored shape changes.
const PROGRAMS_KEY = "programs:v1";
const PROGRAMS_TTL = 15 * 60e3;
const programsCache = { at: 0, list: null, pending: null, failures: 0, retryAt: 0 };
let served = null; // programs() output: { list, day, out }

function refreshPrograms() {
  if (programsCache.pending) return programsCache.pending;
  return (programsCache.pending = fetchPrograms()
    .then(async (list) => {
      Object.assign(programsCache, { at: Date.now(), list, failures: 0, retryAt: 0 });
      served = null;
      await sql`INSERT INTO cache (key, value, fetched_at) VALUES (${PROGRAMS_KEY}, ${JSON.stringify(list)}, ${programsCache.at})
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, fetched_at = EXCLUDED.fetched_at`.catch((err) =>
        console.error("programs: store:", err.message),
      );
    })
    .catch((err) => {
      // Back off 30 s, 1, 2, 4 … minutes, at most the TTL; the old list stays up.
      const n = ++programsCache.failures;
      programsCache.retryAt = Date.now() + Math.min(PROGRAMS_TTL, 30e3 * 2 ** (n - 1));
      console.error("programs:", err.message);
    })
    .finally(() => (programsCache.pending = null)));
}

const programsDue = () =>
  Date.now() - programsCache.at >= PROGRAMS_TTL && Date.now() >= programsCache.retryAt;

if (AIRTABLE_PAT) {
  try {
    const [row] = await sql`SELECT value, fetched_at FROM cache WHERE key = ${PROGRAMS_KEY}`;
    if (row) Object.assign(programsCache, { list: JSON.parse(row.value), at: Number(row.fetched_at) });
  } catch (err) {
    console.error("programs: load:", err.message);
  }
  if (programsDue()) refreshPrograms();
  setInterval(() => programsDue() && refreshPrograms(), 60e3).unref();
}

// The served list, with "active" worked out for today (start has passed, end
// hasn't). Programs with no dates are mostly finished ones that were never
// dated, so they don't count. Rebuilt when the list or the day changes.
async function programs() {
  if (!AIRTABLE_PAT) return null;
  if (!programsCache.list) {
    // Nothing stored yet: wait for the first fetch, but not forever.
    if (Date.now() >= programsCache.retryAt) refreshPrograms();
    if (programsCache.pending) await Promise.race([programsCache.pending, sleep(8e3)]);
    if (!programsCache.list) return null;
  }
  const day = new Date().toISOString().slice(0, 10);
  if (served?.list !== programsCache.list || served.day !== day)
    served = {
      list: programsCache.list,
      day,
      out: programsCache.list.map(({ start, end, ...p }) => ({ ...p, active: !!start && start <= day && (!end || end >= day) })),
    };
  return served.out;
}

// ---------- Admin ----------
const isAdmin = (user) => !!user && (ADMINS.has(user.sub) || (user.slackId && ADMINS.has(user.slackId)));
const airtableLink = (recordId) =>
  recordId && env.RESHIP_AIRTABLE_BASE ? `https://airtable.com/${env.RESHIP_AIRTABLE_BASE}/${encodeURIComponent(env.RESHIP_AIRTABLE_TABLE || "YSWS Project Submission")}/${recordId}` : null;

async function adminState() {
  const [rows, state] = await Promise.all([
    sql`SELECT r.*, u.name AS maker, u.slack_id FROM reships r LEFT JOIN users u ON u.sub = r.user_sub
      WHERE r.status <> 'draft' ORDER BY CASE r.status WHEN 'queued' THEN 1 WHEN 'review' THEN 0 WHEN 'changes' THEN 2
      WHEN 'approved' THEN 0 ELSE 3 END, r.due_at NULLS LAST, r.queued_at`,
    slotState(),
  ]);
  const [{ drafts }] = await sql`SELECT count(*)::int AS drafts FROM reships WHERE status = 'draft'`;
  const [{ outbox }] = await sql`SELECT count(*)::int AS outbox FROM outbox`;
  return {
    slots: state.slots,
    taken: state.taken,
    queued: state.queued,
    drafts,
    outbox,
    services: { ari: ariReady(), ariWebhooks: ariWebhookReady(), airtable: airtableReady() },
    statusLabels: STATUS_LABELS,
    reships: rows.map((r) => ({
      ...toReship(r, state),
      maker: r.maker,
      slackId: r.slack_id,
      ariId: r.ari_id,
      ariState: r.ari_state,
      ariError: r.ari_error,
      airtable: airtableLink(r.airtable_id),
      airtableError: r.airtable_error,
      airtableSyncedAt: r.airtable_synced_at ? new Date(r.airtable_synced_at).getTime() : null,
      airtablePending: r.airtable_dirty,
      unifiedRequestedAt: r.unified_requested_at ? new Date(r.unified_requested_at).getTime() : null,
      review: r.review,
    })),
  };
}

async function admin(req, user, path) {
  if (!isAdmin(user)) return json({ error: "Not an admin." }, 403);
  if (req.method !== "GET" && crossOrigin(req)) return json({ error: "Bad origin" }, 403);
  if (path === "" && req.method === "GET") return json(await adminState());
  if (path === "/settings" && req.method === "PUT") {
    const b = await body(req);
    const slots = Number(b?.slots);
    if (!Number.isInteger(slots) || slots < 0 || slots > 500) return json({ error: "Slots must be a whole number from 0 to 500." }, 422);
    await setSetting("slots", slots);
    await fillSlots();
    tick();
    return json(await adminState());
  }
  const m = path.match(/^\/reships\/(RS-[A-Z0-9]{6})\/(fulfill|unified|resync)$/);
  if (m && req.method === "POST") {
    const [, id, action] = m;
    const r = await getReship(id);
    if (!r) return json({ error: "No such reship." }, 404);
    if (action === "fulfill") {
      if (r.status !== "approved") return json({ error: "Only approved reships can be marked fulfilled." }, 409);
      await sql`UPDATE reships SET status = 'fulfilled', fulfilled_at = now(), airtable_dirty = true, updated_at = now() WHERE id = ${id}`;
      await fillSlots();
    } else if (action === "unified") {
      // Ticks "Automation - Submit to Unified YSWS" on the next sync.
      if (r.status !== "approved" && r.status !== "fulfilled") return json({ error: "Only approved reships go to Unified." }, 409);
      if (r.approved_hours == null) return json({ error: "Ari sent no approved hours for this one." }, 409);
      await sql`UPDATE reships SET unified_requested_at = coalesce(unified_requested_at, now()), airtable_dirty = true, updated_at = now() WHERE id = ${id}`;
    } else {
      await sql`UPDATE reships SET airtable_dirty = true, ari_next_at = NULL, updated_at = now() WHERE id = ${id}`;
    }
    tick();
    return json(await adminState());
  }
  return json({ error: "Not found" }, 404);
}

// ---------- Rate limits ----------
// Fixed windows kept in memory (one replica). Generous: they only stop
// scripts and runaway loops, never someone using the site. Static files are
// not counted. Per-IP limits allow for a whole event behind one address.
const MIN = 60e3;
const HOUR = 60 * MIN;
const buckets = new Map(); // key -> { n, reset }
// Seconds to wait if `key` is over `max` per `windowMs`, else 0.
function over(key, max, windowMs) {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || b.reset <= now) buckets.set(key, (b = { n: 0, reset: now + windowMs }));
  return ++b.n > max ? Math.ceil((b.reset - now) / 1000) : 0;
}
setInterval(() => {
  const now = Date.now();
  for (const [k, b] of buckets) if (b.reset <= now) buckets.delete(k);
}, MIN).unref();
// Production sits behind Cloudflare, which sets CF-Connecting-IP.
const clientIp = (req, srv) =>
  req.headers.get("cf-connecting-ip") ||
  (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() ||
  srv.requestIP(req)?.address ||
  "unknown";
// A 429 if this request is over a limit, else null.
function rateLimit(req, srv, pathname) {
  const isAuth = pathname.startsWith("/auth/");
  if (!isAuth && !pathname.startsWith("/api/")) return null;
  const ip = clientIp(req, srv);
  let wait = isAuth ? over(`auth:${ip}`, 300, MIN) : over(`api:${ip}`, 1200, MIN);
  const sub = !wait && !isAuth && sessionOf(req)?.sub;
  if (sub) {
    const write = req.method !== "GET" && req.method !== "HEAD";
    wait = over(`user:${sub}`, 300, MIN);
    // Each of these asks Hackatime for the project list.
    if (!wait && pathname.endsWith("/hackatime") && req.method !== "DELETE") wait = over(`ht:${sub}`, 60, MIN);
    if (!wait && write) wait = over(`write:${sub}`, 60, MIN);
    if (!wait && pathname === "/api/reships" && req.method === "POST")
      wait = over(`new:${sub}`, 30, HOUR) || over(`newday:${sub}`, 100, 24 * HOUR);
  }
  if (!wait) return null;
  const headers = { "Retry-After": String(wait) };
  if (isAuth) return page("Slow down a little", "Too many sign-in attempts from this network. Try again in a minute.", 429, undefined, headers);
  return Response.json(
    { error: "Too many requests. Try again in a moment." },
    { status: 429, headers: { ...headers, "Cache-Control": "no-store" } },
  );
}

// ---------- Routes ----------
const signedIn = (req, fn) => {
  const user = sessionOf(req);
  return user ? fn(user) : json({ error: "Sign in first." }, 401);
};

if (airtableReady()) ensureFields().catch((err) => console.error("airtable setup:", err.message));
startWorker();

const server = Bun.serve({
  port: PORT,
  hostname: env.HOST || "0.0.0.0",
  maxRequestBodySize: 6 * 1024 * 1024,
  async fetch(req, srv) {
    const { pathname } = new URL(req.url);
    if (pathname === "/healthz") return new Response("ok");
    const limited = rateLimit(req, srv, pathname);
    if (limited) return limited;
    if (pathname === "/auth/login") return login(req);
    if (pathname === "/auth/callback") return callback(req);
    if (pathname === "/auth/logout" && req.method === "POST")
      return redirect("/", { "Set-Cookie": cookie(SESSION, "", 0) });
    if (pathname === "/api/me") {
      const user = sessionOf(req);
      // Signed out is a normal state for the landing page, not an error.
      if (!user) return json({ user: null });
      const { exp, ...profile } = user;
      return json({ user: { ...profile, admin: isAdmin(user) } });
    }
    if (pathname === "/auth/hackatime") return hackatimeConnect(req);
    if (pathname === "/auth/hackatime/callback") return hackatimeCallback(req);
    if (pathname === "/api/hackatime")
      return signedIn(req, async (user) => {
        if (req.method === "DELETE") {
          if (crossOrigin(req)) return json({ error: "Bad origin" }, 403);
          await sql`DELETE FROM hackatime WHERE user_sub = ${user.sub}`;
          return json({ connected: false });
        }
        const r = await hackatimeProjects(user);
        if (r.code === "unconfigured") return json({ configured: false, connected: false });
        if (r.code === "disconnected") return json({ configured: true, connected: false, reason: r.error });
        if (r.error) return json({ configured: true, connected: true, error: r.error }, r.status);
        return json({ configured: true, connected: true, projects: r.projects });
      });
    if (pathname === "/api/programs") {
      const list = await programs();
      if (!list) return json({ error: "The program list isn't available right now." }, 503);
      return Response.json({ programs: list }, { headers: { "Cache-Control": "public, max-age=300, stale-while-revalidate=86400" } });
    }
    if (pathname === "/api/slots") {
      const s = await slotState();
      return json({ slots: s.slots, taken: s.taken, free: s.free, queued: s.queued });
    }
    if (pathname === "/api/identity")
      return signedIn(req, async (user) => {
        const r = await identityOf(user.sub);
        return json({ ...r, identity: r.identity && { ...r.identity, slackId: undefined } });
      });
    if (pathname === "/api/screenshots")
      return signedIn(req, (user) => (req.method === "POST" ? uploadScreenshot(req, user) : json({ error: "Method not allowed" }, 405)));
    if (pathname.startsWith("/media/")) return media(pathname.slice(7).replace(/\.\w+$/, ""));
    if (pathname === "/api/ari/webhook" && req.method === "POST") return handleWebhook(req);
    const action = pathname.match(/^\/api\/reships\/(RS-[A-Z0-9]{6})(?:\/(hackatime|ship))?$/);
    if (action)
      return signedIn(req, (user) => {
        const [, id, what] = action;
        if (!what) return req.method === "DELETE" ? deleteReship(req, user, id) : json({ error: "Method not allowed" }, 405);
        if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
        return what === "ship" ? shipReship(req, user, id) : linkHackatime(req, user, id);
      });
    if (pathname === "/api/reships")
      return signedIn(req, async (user) => {
        if (req.method === "GET") return json({ reships: await reshipsOf(user.sub) });
        if (req.method === "POST") return createReship(req, user);
        return json({ error: "Method not allowed" }, 405);
      });
    if (pathname === "/api/admin" || pathname.startsWith("/api/admin/"))
      return signedIn(req, (user) => admin(req, user, pathname.slice(10)));
    if (pathname === "/admin.html") return Response.redirect(new URL("/admin", req.url), 302);
    if (pathname === "/admin" || pathname === "/admin/") {
      const user = sessionOf(req);
      if (!user) return redirect(retryLink("/admin"));
      if (!isAdmin(user)) return page("Not for you", "This page is for Reship's reviewers. Your Slack ID isn't on the list.", 403);
      return serveFile("/admin.html");
    }
    if (pathname === "/dashboard" || pathname === "/dashboard/") {
      if (!sessionOf(req)) return redirect("/auth/login");
      // Same page as the landing: it opens straight into the box.
      return serveFile("/index.html");
    }
    if (pathname === "/") return serveFile("/index.html");
    return serveFile(pathname);
  },
});
console.log(`reship server on ${server.url} (public ${PUBLIC_URL}; ari ${ariReady() ? "on" : "off"}, airtable ${airtableReady() ? "on" : "off"})`);
