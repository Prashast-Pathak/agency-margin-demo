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
  nodeEnv: str("NODE_ENV", "development"),
  port: num("PORT", 8787),
  bindHost: str("BIND_HOST", "127.0.0.1"),
  dbPath: resolve(ROOT, str("DB_PATH", "./data/agency.db")),
  rawStoreDir: resolve(ROOT, str("RAW_STORE_DIR", "./data/raw")),
  backupDir: resolve(ROOT, str("BACKUP_DIR", "./data/backups")),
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
  maxBodyBytes: num("MAX_BODY_BYTES", 1_000_000),
  trustProxy: str("TRUST_PROXY") === "1",
  env: (k: string) => str(k),
};

/** Fail closed for production misconfiguration while keeping local demo setup frictionless. */
export function startupConfigErrors(): string[] {
  const errors: string[] = [];
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65_535) {
    errors.push("PORT must be an integer between 1 and 65535");
  }
  if (!Number.isInteger(config.maxBodyBytes) || config.maxBodyBytes < 1_024 || config.maxBodyBytes > 10_000_000) {
    errors.push("MAX_BODY_BYTES must be between 1024 and 10000000");
  }
  if (config.nodeEnv === "production") {
    if (config.apiToken.length < 32) errors.push("API_TOKEN must be at least 32 characters in production");
    if (config.tokenEncKey.length < 32) errors.push("TOKEN_ENC_KEY must be at least 32 characters in production");
    if (!/^https:\/\//i.test(config.publicBaseUrl)) errors.push("PUBLIC_BASE_URL must use https:// in production");
  }
  return errors;
}
