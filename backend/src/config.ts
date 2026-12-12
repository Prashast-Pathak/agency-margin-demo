import { readFileSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// Minimal .env loader (no dependency). Real env vars win.
const envFile = resolve(ROOT, ".env");
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

const num = (k: string, d: number) => {
  const v = Number(process.env[k]);
  return Number.isFinite(v) && process.env[k] !== "" && process.env[k] !== undefined ? v : d;
};
const str = (k: string, d = "") => process.env[k] ?? d;

export const config = {
  port: num("PORT", 8787),
  dbPath: resolve(ROOT, str("DB_PATH", "./data/agency.db")),
  apiToken: str("API_TOKEN"),
  publicBaseUrl: str("PUBLIC_BASE_URL", "http://localhost:8787"),
  tokenEncKey: str("TOKEN_ENC_KEY"),
  teamAvailableHours: num("TEAM_AVAILABLE_HOURS", 1440),
  targetMarginPct: num("TARGET_MARGIN_PCT", 35),
  watchBurnPct: num("WATCH_BURN_PCT", 90),
  defaultOverageRateUsd: num("DEFAULT_OVERAGE_RATE_USD", 175),
  anthropicKey: str("ANTHROPIC_API_KEY"),
  anthropicModel: str("ANTHROPIC_MODEL", "claude-sonnet-5-5"),
  alertWebhookUrl: str("ALERT_WEBHOOK_URL"),
  emailWebhookUrl: str("EMAIL_WEBHOOK_URL"),
  emailFrom: str("EMAIL_FROM", "delivery@youragency.com"),
  agencyTz: str("AGENCY_TZ", "UTC"),
  webhookSecret: str("WEBHOOK_SECRET"),
  env: (k: string) => str(k),
};
