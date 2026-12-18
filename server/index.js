// Reship server: serves the built site, signs people in with Hack Club Auth
// (OpenID Connect, authorization-code flow) and guards the dashboard.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { join, normalize } from "node:path";

const env = process.env;
const PORT = Number(env.PORT || 8787);
const PUBLIC_URL = (env.PUBLIC_URL || `http://127.0.0.1:${PORT}`).replace(/\/$/, "");
const CLIENT_ID = env.HCA_CLIENT_ID || "";
const CLIENT_SECRET = env.HCA_CLIENT_SECRET || "";
const SCOPES = env.HCA_SCOPES || "openid profile email slack_id verification_status";
const SESSION_SECRET = env.SESSION_SECRET || "";
const DIST = join(import.meta.dir, "..", "dist");
const SECURE = PUBLIC_URL.startsWith("https://");

// From https://auth.hackclub.com/.well-known/openid-configuration
const HCA = {
  authorize: "https://auth.hackclub.com/oauth/authorize",
  token: "https://auth.hackclub.com/oauth/token",
  userinfo: "https://auth.hackclub.com/oauth/userinfo",
};

const SESSION = "reship_session";
const STATE = "reship_oauth_state";
const SESSION_DAYS = 14;

if (!SESSION_SECRET && env.NODE_ENV === "production")
  throw new Error("SESSION_SECRET is required in production");
// Dev only: a per-process secret, so sessions reset on restart.
const secret = SESSION_SECRET || randomBytes(32).toString("hex");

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
function cookie(name, value, maxAge) {
  return [
    `${name}=${encodeURIComponent(value)}`,
    "Path=/",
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
function page(title, message, status) {
  const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} — Reship</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#171715;color:#ece2ca;font:16px/1.5 system-ui,sans-serif}main{max-width:420px;padding:32px}h1{font-size:22px;margin:0 0 8px}a{color:#f25320}</style><main><h1>${title}</h1><p>${message}</p><p><a href="/">Back to Reship</a></p></main>`;
  return new Response(html, { status, headers: { "Content-Type": "text/html; charset=utf-8" } });
}

// ---------- Hack Club Auth ----------
function login(req) {
  if (!CLIENT_ID || !CLIENT_SECRET)
    return page("Sign-in isn't set up yet", "Hack Club Auth credentials are missing on this server (HCA_CLIENT_ID and HCA_CLIENT_SECRET).", 503);
  const state = randomBytes(24).toString("base64url");
  const url = new URL(HCA.authorize);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: `${PUBLIC_URL}/auth/callback`,
    scope: SCOPES,
    state,
  });
  return redirect(url.href, { "Set-Cookie": cookie(STATE, state, 600) });
}

async function callback(req) {
  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const expected = cookies(req)[STATE];
  const clearState = cookie(STATE, "", 0);
  if (url.searchParams.get("error"))
    return page("Sign-in was cancelled", "Hack Club Auth didn't complete the sign-in. You can try again.", 400);
  if (!code || !state || !expected || state !== expected)
    return page("Sign-in expired", "That sign-in link is no longer valid. Start again from Reship.", 400);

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
    return page("Sign-in failed", "Hack Club Auth rejected the sign-in. Try again in a moment.", 502);
  }
  const { access_token } = await tokenRes.json();
  const infoRes = await fetch(HCA.userinfo, { headers: { Authorization: `Bearer ${access_token}` } });
  if (!infoRes.ok) {
    console.error("userinfo failed", infoRes.status, await infoRes.text());
    return page("Sign-in failed", "Couldn't read your Hack Club profile. Try again in a moment.", 502);
  }
  const info = await infoRes.json();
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
  const headers = new Headers({ Location: "/dashboard" });
  headers.append("Set-Cookie", clearState);
  headers.append("Set-Cookie", cookie(SESSION, seal(user), SESSION_DAYS * 86400));
  return new Response(null, { status: 302, headers });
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

const server = Bun.serve({
  port: PORT,
  hostname: env.HOST || "0.0.0.0",
  async fetch(req) {
    const { pathname } = new URL(req.url);
    if (pathname === "/healthz") return new Response("ok");
    if (pathname === "/auth/login") return login(req);
    if (pathname === "/auth/callback") return callback(req);
    if (pathname === "/auth/logout" && req.method === "POST")
      return redirect("/", { "Set-Cookie": cookie(SESSION, "", 0) });
    if (pathname === "/api/me") {
      const user = sessionOf(req);
      // Signed out is a normal state for the landing page, not an error.
      if (!user) return json({ user: null });
      const { exp, ...profile } = user;
      return json({ user: profile });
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
console.log(`reship server on ${server.url} (public ${PUBLIC_URL})`);
