import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { config } from "./config.ts";
import { unseal } from "./crypto.ts";

function arg(name: string): string | null {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] ?? null : null;
}

export function restoreBackup(backupName: string, confirmed: boolean, targetDbPath = config.dbPath, targetRawDir = config.rawStoreDir) {
  if (!confirmed) throw new Error("Restore is destructive; pass --confirm explicitly");
  const sealedPath = join(config.backupDir, backupName);
  if (!existsSync(sealedPath) || !backupName.endsWith(".sqlite.sealed")) throw new Error("Backup not found");
  const encoded = unseal(readFileSync(sealedPath, "utf8"));
  if (!encoded) throw new Error("Backup could not be decrypted");
  const tmp = `${targetDbPath}.restore-${Date.now()}`;
  writeFileSync(tmp, Buffer.from(encoded, "base64"), { mode: 0o600 });
  const check = new DatabaseSync(tmp);
  const integrity = check.prepare("PRAGMA integrity_check").get() as { integrity_check: string };
  check.close();
  if (integrity.integrity_check !== "ok") throw new Error("Backup failed SQLite integrity check");
  mkdirSync(join(targetDbPath, ".."), { recursive: true });
  renameSync(tmp, targetDbPath);
  const rawName = backupName.replace(/\.sqlite\.sealed$/, ".raw.json.sealed");
  const rawPath = join(config.backupDir, rawName);
  const rawEncoded = existsSync(rawPath) ? unseal(readFileSync(rawPath, "utf8")) : null;
  if (rawEncoded) {
    mkdirSync(targetRawDir, { recursive: true });
    const raw = JSON.parse(rawEncoded) as Record<string, string>;
    for (const [name, contents] of Object.entries(raw)) writeFileSync(join(targetRawDir, name), Buffer.from(contents, "base64"), { mode: 0o600 });
  }
  return { restored: backupName, integrity: "ok", raw_store_restored: Boolean(rawEncoded) };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const backup = arg("--backup");
  if (!backup) { console.error(`usage: npm run restore -- --backup <file.sqlite.sealed> --confirm`); process.exit(2); }
  console.log(JSON.stringify(restoreBackup(backup, process.argv.includes("--confirm"))));
}
