import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join, basename } from "node:path";
import { db } from "./db.ts";
import { config } from "./config.ts";
import { seal } from "./crypto.ts";

function stamp() { return new Date().toISOString().replace(/[:.]/g, "-"); }
function sqlPath(path: string) { return path.replace(/'/g, "''"); }

export function backupNow() {
  mkdirSync(config.backupDir, { recursive: true });
  const id = stamp();
  const sqlitePath = join(config.backupDir, `marginbrief-${id}.sqlite`);
  db().exec(`VACUUM INTO '${sqlPath(sqlitePath)}'`);
  const encryptedDb = `${sqlitePath}.sealed`;
  writeFileSync(encryptedDb, seal(readFileSync(sqlitePath).toString("base64"))!, { mode: 0o600 });
  unlinkSync(sqlitePath);
  const raw: Record<string, string> = {};
  if (existsSync(config.rawStoreDir)) for (const name of readdirSync(config.rawStoreDir)) {
    const path = join(config.rawStoreDir, name);
    if (name.endsWith(".sealed") && existsSync(path)) raw[name] = readFileSync(path).toString("base64");
  }
  writeFileSync(join(config.backupDir, `marginbrief-${id}.raw.json.sealed`), seal(JSON.stringify(raw))!, { mode: 0o600 });
  rotateBackups();
  return { id, database: basename(encryptedDb), raw_files: Object.keys(raw).length };
}

export function listBackups() {
  if (!existsSync(config.backupDir)) return [];
  return readdirSync(config.backupDir).filter((name) => name.endsWith(".sqlite.sealed")).sort().reverse().map((name) => ({ name, path: join(config.backupDir, name) }));
}

function rotateBackups() {
  const files = listBackups();
  // Keep seven newest daily snapshots plus four weekly samples from the older tail.
  const keep = new Set([...files.slice(0, 7), ...files.slice(7).filter((_, index) => index % 7 === 0).slice(0, 4)].map((item) => item.name));
  for (const item of files.filter((candidate) => !keep.has(candidate.name))) {
    try { unlinkSync(item.path); } catch { /* next run retries */ }
    const raw = item.path.replace(/\.sqlite\.sealed$/, ".raw.json.sealed");
    try { unlinkSync(raw); } catch { /* paired file may already be gone */ }
  }
}
