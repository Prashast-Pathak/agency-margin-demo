import { randomBytes, scryptSync, timingSafeEqual, createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { db } from "./db.ts";

export type Role = "owner" | "finance" | "delivery_lead" | "viewer";
export type AuthContext = { user_id: string; username: string; role: Role; csrf_token?: string; api_token?: boolean };

const hashToken = (v: string) => createHash("sha256").update(v).digest("hex");

export function hashPassword(password: string): string {
  if (password.length < 12) throw new Error("Password must be at least 12 characters");
  const salt = randomBytes(16);
  const derived = scryptSync(password, salt, 64, { N: 16_384, r: 8, p: 1 });
  return `scrypt$${salt.toString("base64url")}$${derived.toString("base64url")}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const [, saltRaw, hashRaw] = stored.split("$");
  if (!saltRaw || !hashRaw) return false;
  const expected = Buffer.from(hashRaw, "base64url");
  const actual = scryptSync(password, Buffer.from(saltRaw, "base64url"), expected.length, { N: 16_384, r: 8, p: 1 });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function createUser(username: string, password: string, role: Role): { id: string; username: string; role: Role } {
  const name = username.trim().toLowerCase().slice(0, 120);
  if (!/^[a-z0-9][a-z0-9._-]{2,119}$/.test(name)) throw new Error("Invalid username");
  if (!["owner", "finance", "delivery_lead", "viewer"].includes(role)) throw new Error("Invalid role");
  const id = randomBytes(16).toString("hex");
  db().prepare("INSERT INTO users (id, username, password_hash, role) VALUES (?, ?, ?, ?)").run(id, name, hashPassword(password), role);
  return { id, username: name, role };
}

export function userCount(): number { return Number((db().prepare("SELECT COUNT(*) AS n FROM users WHERE active = 1").get() as { n: number }).n || 0); }

export function login(username: string, password: string): { token: string; csrf_token: string; user: AuthContext } | null {
  const row = db().prepare("SELECT id, username, password_hash, role FROM users WHERE username = ? AND active = 1").get(username.trim().toLowerCase()) as any;
  if (!row || !verifyPassword(password, row.password_hash)) return null;
  const token = randomBytes(32).toString("base64url");
  const csrf = randomBytes(24).toString("base64url");
  db().prepare("INSERT INTO sessions (token_hash, user_id, csrf_token, expires_at) VALUES (?, ?, ?, datetime('now', '+12 hours'))").run(hashToken(token), row.id, csrf);
  return { token, csrf_token: csrf, user: { user_id: row.id, username: row.username, role: row.role } };
}

export function logout(token: string) { db().prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(token)); }

function cookies(req: IncomingMessage): Record<string, string> {
  return Object.fromEntries(String(req.headers.cookie ?? "").split(";").map((v) => v.trim().split("=")).filter((p) => p.length === 2));
}

export function sessionToken(req: IncomingMessage): string | null { return cookies(req).mb_session ?? null; }

export function contextFromRequest(req: IncomingMessage, apiToken: string): AuthContext | null {
  const bearer = String(req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
  if (apiToken && bearer && bearer.length === apiToken.length && timingSafeEqual(Buffer.from(bearer), Buffer.from(apiToken))) {
    return { user_id: "api", username: "api-script", role: "owner", api_token: true };
  }
  const token = sessionToken(req);
  if (!token) return apiToken ? null : { user_id: "dev", username: "development", role: "owner" };
  const row = db().prepare(`SELECT u.id, u.username, u.role, s.csrf_token FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > datetime('now') AND u.active = 1`).get(hashToken(token)) as any;
  if (!row) return null;
  db().prepare("UPDATE sessions SET last_seen_at = datetime('now') WHERE token_hash = ?").run(hashToken(token));
  return { user_id: row.id, username: row.username, role: row.role, csrf_token: row.csrf_token };
}

export function roleAllowed(ctx: AuthContext, roles: Role[]): boolean { return ctx.api_token === true || roles.includes(ctx.role); }
