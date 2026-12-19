// Encryption at rest for tokens and personal data (AES-256-GCM).
// Keys come from DATA_KEY when set (base64, 32 bytes), else from
// SESSION_SECRET, so rotating SESSION_SECRET alone doesn't lose data once
// DATA_KEY is set.
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";

const env = process.env;
if (!env.SESSION_SECRET && env.NODE_ENV === "production") throw new Error("SESSION_SECRET is required in production");
// Dev only: a per-process secret, so sessions reset on restart.
export const secret = env.SESSION_SECRET || randomBytes(32).toString("hex");

const root = env.DATA_KEY ? Buffer.from(env.DATA_KEY, "base64") : null;
if (root && root.length !== 32) throw new Error("DATA_KEY must be 32 bytes, base64");
const derive = (label) => createHmac("sha256", root || secret).update(label).digest();

const b64 = (buf) => Buffer.from(buf).toString("base64url");
function lock(key, text) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([c.update(text, "utf8"), c.final()]);
  return [iv, c.getAuthTag(), body].map(b64).join(".");
}
function unlock(key, sealed) {
  if (!sealed) return null;
  try {
    const [iv, tag, body] = sealed.split(".").map((p) => Buffer.from(p, "base64url"));
    const d = createDecipheriv("aes-256-gcm", key, iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(body), d.final()]).toString("utf8");
  } catch {
    return null; // key changed: treat as missing
  }
}

// Hackatime tokens keep their original key (from SESSION_SECRET) so existing
// connections survive the move to Postgres.
const tokenKey = createHmac("sha256", secret).update("reship hackatime token v1").digest();
export const lockToken = (token) => lock(tokenKey, token);
export const unlockToken = (sealed) => unlock(tokenKey, sealed);

const identityKey = derive("reship identity v1");
export const lockIdentity = (data) => lock(identityKey, JSON.stringify(data));
export function unlockIdentity(sealed) {
  const text = unlock(identityKey, sealed);
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}
