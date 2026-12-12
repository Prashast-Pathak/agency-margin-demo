import { createCipheriv, createDecipheriv, randomBytes, createHash } from "node:crypto";
import { config } from "./config.ts";

// AES-256-GCM at rest for OAuth tokens. Without TOKEN_ENC_KEY tokens are stored as "plain:" (dev only).
const key = () => createHash("sha256").update(config.tokenEncKey).digest();

export function seal(v: string | null | undefined): string | null {
  if (v == null) return null;
  if (!config.tokenEncKey) return "plain:" + v;
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(), iv);
  const enc = Buffer.concat([c.update(v, "utf8"), c.final()]);
  return "gcm:" + Buffer.concat([iv, c.getAuthTag(), enc]).toString("base64");
}

export function unseal(v: string | null | undefined): string | null {
  if (v == null) return null;
  if (v.startsWith("plain:")) return v.slice(6);
  if (!v.startsWith("gcm:")) return v;
  const raw = Buffer.from(v.slice(4), "base64");
  const d = createDecipheriv("aes-256-gcm", key(), raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8");
}
