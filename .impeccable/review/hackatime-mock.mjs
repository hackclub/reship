// Run: bun .impeccable/review/hackatime-mock.mjs (port 8790). Point a Reship server at it with
// HACKATIME_URL=http://127.0.0.1:8790 HACKATIME_CLIENT_ID=test-id HACKATIME_CLIENT_SECRET=test-secret.
// Mock Hackatime: OAuth (PKCE S256) + the three read endpoints.
import { createHash } from "node:crypto";
const codes = new Map();
const TOKEN = "mock-token-123";
let slack = process.env.MOCK_SLACK || "U123";
Bun.serve({ port: 8790, async fetch(req) {
  const u = new URL(req.url);
  if (u.pathname === "/oauth/authorize") {
    const p = u.searchParams;
    if (p.get("client_id") !== "test-id" || p.get("scope") !== "profile read" || p.get("code_challenge_method") !== "S256") return new Response("bad authorize", { status: 400 });
    const code = "c" + Math.random().toString(36).slice(2);
    codes.set(code, p.get("code_challenge"));
    const back = new URL(p.get("redirect_uri")); back.searchParams.set("code", code); back.searchParams.set("state", p.get("state"));
    return Response.redirect(back.href, 302);
  }
  if (u.pathname === "/oauth/token" && req.method === "POST") {
    const f = new URLSearchParams(await req.text());
    const ch = codes.get(f.get("code"));
    const ok = ch && f.get("client_secret") === "test-secret" && createHash("sha256").update(f.get("code_verifier") || "").digest("base64url") === ch;
    console.log("token exchange", ok ? "ok" : "REJECTED");
    return ok ? Response.json({ access_token: TOKEN, token_type: "Bearer", scope: "profile read" }) : Response.json({ error: "invalid_grant" }, { status: 400 });
  }
  if (req.headers.get("authorization") !== `Bearer ${TOKEN}`) return new Response("unauthorized", { status: 401 });
  if (u.pathname === "/api/v1/authenticated/api_keys") { console.log("!!! api_keys called"); return new Response("no", { status: 418 }); }
  if (u.pathname === "/api/v1/authenticated/me") return Response.json({ id: 42, emails: ["x@example.com"], slack_id: slack, github_username: "x", trust_factor: { trust_level: "green", trust_value: 1 } });
  if (u.pathname === "/api/v1/authenticated/projects") return Response.json({ projects: [
    { name: "terminal-pet", total_seconds: 101234, most_recent_heartbeat: new Date(Date.now() - 2*864e5).toISOString(), languages: ["Rust"], archived: false },
    { name: "terminal-pet-web", total_seconds: 36900, most_recent_heartbeat: new Date(Date.now() - 5*864e5).toISOString(), languages: ["TS"], archived: false },
    { name: "dotfiles", total_seconds: 4000, most_recent_heartbeat: new Date(Date.now() - 90*864e5).toISOString(), languages: [], archived: true },
    { name: "empty", total_seconds: 0, most_recent_heartbeat: null, languages: [], archived: false },
  ] });
  return new Response("nf", { status: 404 });
}});
console.log("mock hackatime on 8790");
