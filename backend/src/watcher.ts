import { existsSync, readdirSync, readFileSync, statSync, watch, type FSWatcher } from "node:fs";
import { createHash } from "node:crypto";
import { db } from "./db.ts";
import { recordRawCsv, stageRawCsv } from "./staging.ts";
import { log } from "./log.ts";

const csvPath = (path: string) => /\.csv$/i.test(path);

export function enqueueFile(path: string): number | null {
  if (!existsSync(path) || !csvPath(path)) return null;
  const stat = statSync(path);
  if (!stat.isFile() || stat.size > 10_000_000) return null;
  const fingerprint = createHash("sha256").update(`${path}\0${stat.size}\0${stat.mtimeMs}`).digest("hex");
  const d = db();
  const result = d.prepare(`INSERT OR IGNORE INTO intake_jobs (kind, path, fingerprint, status)
    VALUES ('file', ?, ?, 'queued')`).run(path, fingerprint);
  return Number(result.changes) ? Number(result.lastInsertRowid) : null;
}

export function scanFolder(path: string): number {
  if (!existsSync(path)) return 0;
  const files = readdirSync(path, { withFileTypes: true }).filter((entry) => entry.isFile() && csvPath(entry.name));
  let queued = 0;
  for (const entry of files) if (enqueueFile(`${path}/${entry.name}`)) queued++;
  db().prepare(`INSERT INTO watch_folders (path, enabled, last_scan_at) VALUES (?, 1, datetime('now'))
    ON CONFLICT(path) DO UPDATE SET last_scan_at = datetime('now')`).run(path);
  return queued;
}

export function runIntakeJobs(limit = 5): { succeeded: number; failed: number } {
  const d = db();
  const jobs = d.prepare("SELECT id, path, fingerprint FROM intake_jobs WHERE status IN ('queued','failed') AND attempts < 5 ORDER BY id LIMIT ?").all(Math.max(1, Math.min(limit, 20))) as { id: number; path: string; fingerprint: string | null }[];
  let succeeded = 0, failed = 0;
  for (const job of jobs) {
    d.prepare("UPDATE intake_jobs SET status = 'running', attempts = attempts + 1, started_at = datetime('now'), error_message = NULL WHERE id = ?").run(job.id);
    try {
      const stat = statSync(job.path);
      const currentFingerprint = createHash("sha256").update(`${job.path}\0${stat.size}\0${stat.mtimeMs}`).digest("hex");
      if (job.fingerprint && currentFingerprint !== job.fingerprint) {
        d.prepare("UPDATE intake_jobs SET status = 'queued', attempts = attempts - 1, error_message = 'File changed while being written', finished_at = NULL WHERE id = ?").run(job.id);
        continue;
      }
      const csv = readFileSync(job.path, "utf8");
      const raw = recordRawCsv(csv, job.path.split("/").pop() ?? null, "folder-watcher");
      if (!raw.duplicate) stageRawCsv(raw.id, csv, "Folder intake requires review before approval");
      d.prepare("UPDATE intake_jobs SET status = 'succeeded', raw_file_id = ?, finished_at = datetime('now') WHERE id = ?").run(raw.id, job.id);
      succeeded++;
    } catch (err) {
      d.prepare("UPDATE intake_jobs SET status = 'failed', error_message = ?, finished_at = datetime('now') WHERE id = ?").run(String((err as Error).message).slice(0, 300), job.id);
      failed++;
      log.warn("intake job failed", { job_id: job.id });
    }
  }
  return { succeeded, failed };
}

export function startFolderWatcher(folders: string[]) {
  const watchers: FSWatcher[] = [];
  const timers = new Map<string, NodeJS.Timeout>();
  const rescan = () => folders.forEach((folder) => { try { scanFolder(folder); } catch { /* next periodic scan retries */ } });
  for (const folder of folders) {
    try {
      if (!existsSync(folder)) continue;
      watchers.push(watch(folder, () => {
        const old = timers.get(folder); if (old) clearTimeout(old);
        timers.set(folder, setTimeout(() => { scanFolder(folder); runIntakeJobs(); }, 750));
      }));
    } catch { /* periodic rescan is the fallback */ }
  }
  rescan();
  const interval = setInterval(() => { rescan(); runIntakeJobs(); }, 60_000);
  interval.unref();
  return () => { watchers.forEach((w) => w.close()); clearInterval(interval); timers.forEach(clearTimeout); };
}

export function configuredFolders(): string[] {
  return String(process.env.INBOX_DIRS ?? "").split(",").map((v) => v.trim()).filter(Boolean);
}
