import { existsSync, readdirSync, readFileSync, statSync, watch, type FSWatcher } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { db } from "./db.ts";
import { recordRawCsv, stageRawCsv } from "./staging.ts";
import { xlsxToCsv } from "./xlsx.ts";
import { log } from "./log.ts";
import { csvRecords } from './csvRecords.ts';
import { matchSourceProfile } from "./sourceProfiles.ts";

const allowedPath = (path: string) => /\.(csv|xlsx)$/i.test(path);

function sourceKindForFile(name: string): "time" | "revenue" | "tasks" | null {
  const lower = name.toLowerCase();
  if (/(time|hour|timesheet|utili[sz]ation)/.test(lower)) return "time";
  if (/(revenue|invoice|billing|sales)/.test(lower)) return "revenue";
  if (/(task|todo|ticket|worklog)/.test(lower)) return "tasks";
  return null;
}

function headerCells(csv: string): string[] {
  const firstLine = csv.replace(/\r\n?/g, "\n").split("\n").find((line) => line.trim().length > 0) ?? "";
  return firstLine.split(",").map((cell) => cell.trim().replace(/^\"|\"$/g, "")).filter(Boolean);
}

export function enqueueFile(path: string): number | null {
  if (!existsSync(path) || !allowedPath(path)) return null;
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
  const files = readdirSync(path, { withFileTypes: true }).filter((entry) => entry.isFile() && allowedPath(entry.name));
  let queued = 0;
  for (const entry of files) if (enqueueFile(`${path}/${entry.name}`)) queued++;
  db().prepare(`INSERT INTO watch_folders (path, enabled, last_scan_at) VALUES (?, 1, datetime('now'))
    ON CONFLICT(path) DO UPDATE SET last_scan_at = datetime('now')`).run(path);
  return queued;
}

export function runIntakeJobs(limit = 5): { succeeded: number; failed: number } {
  const d = db();
  const jobs = d.prepare("SELECT id, path, fingerprint, attempts FROM intake_jobs WHERE status IN ('queued','failed') AND attempts < 5 AND (next_run_at IS NULL OR next_run_at <= datetime('now')) ORDER BY id LIMIT ?").all(Math.max(1, Math.min(limit, 20))) as { id: number; path: string; fingerprint: string | null; attempts: number }[];
  let succeeded = 0, failed = 0;
  for (const job of jobs) {
    d.prepare("UPDATE intake_jobs SET status = 'running', attempts = attempts + 1, started_at = datetime('now'), error_message = NULL, locked_by = ?, locked_until = datetime('now', '+10 minutes') WHERE id = ?").run(randomUUID(), job.id);
    try {
      const stat = statSync(job.path);
      const currentFingerprint = createHash("sha256").update(`${job.path}\0${stat.size}\0${stat.mtimeMs}`).digest("hex");
      if (job.fingerprint && currentFingerprint !== job.fingerprint) {
        d.prepare("UPDATE intake_jobs SET status = 'queued', attempts = attempts - 1, error_message = 'File changed while being written', finished_at = NULL, locked_by = NULL, locked_until = NULL WHERE id = ?").run(job.id);
        continue;
      }
      const originalName = job.path.split("/").pop() ?? null;
      const csv = /\.xlsx$/i.test(job.path) ? xlsxToCsv(readFileSync(job.path)) : readFileSync(job.path, "utf8");
      if (csvRecords(csv).length > 2001) throw new Error("File exceeds the 2,000 row limit");
      const raw = recordRawCsv(csv, originalName, "folder-watcher");
      if (!raw.duplicate) {
        const kind = originalName ? sourceKindForFile(originalName) : null;
        const profile = kind ? matchSourceProfile(originalName, kind, headerCells(csv)) : null;
        const reason = profile?.structuralDrift
          ? "STRUCTURAL DRIFT: report headers changed. Previous approved data remains live."
          : "Folder intake requires review before approval";
        stageRawCsv(raw.id, csv, reason);
        if (profile?.profile) {
          d.prepare("UPDATE raw_files SET source_profile_id = ?, status = ? WHERE id = ?")
            .run(profile.profile.id, profile.structuralDrift ? "held" : "staged", raw.id);
        }
      }
      d.prepare("UPDATE intake_jobs SET status = 'succeeded', raw_file_id = ?, finished_at = datetime('now'), next_run_at = NULL, locked_by = NULL, locked_until = NULL WHERE id = ?").run(raw.id, job.id);
      succeeded++;
    } catch (err) {
      const retryAt = new Date(Date.now() + Math.min(60 * 60_000, 5_000 * (2 ** Math.max(0, job.attempts)))).toISOString().replace("T", " ").slice(0, 19);
      d.prepare("UPDATE intake_jobs SET status = 'failed', error_message = ?, finished_at = datetime('now'), next_run_at = ?, locked_by = NULL, locked_until = NULL WHERE id = ?").run(String((err as Error).message).slice(0, 300), retryAt, job.id);
      failed++;
      log.warn("intake job failed", { job_id: job.id });
    }
  }
  return { succeeded, failed };
}

export function startFolderWatcher(folders: string[]) {
  db().prepare("UPDATE intake_jobs SET status = 'queued', error_message = 'Recovered after process restart', locked_by = NULL, locked_until = NULL WHERE status = 'running'").run();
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

export function listWatchFolders() {
  return db().prepare("SELECT path, enabled, last_scan_at, created_at FROM watch_folders ORDER BY path").all();
}

export function addWatchFolder(path: string) {
  const normalized = path.trim();
  if (!normalized || !(normalized.startsWith("/") || /^[A-Za-z]:[\\/]/.test(normalized))) throw new Error("Folder path must be absolute");
  if (!existsSync(normalized) || !statSync(normalized).isDirectory()) throw new Error("Folder does not exist");
  db().prepare(`INSERT INTO watch_folders (path, enabled, last_scan_at) VALUES (?, 1, datetime('now'))
    ON CONFLICT(path) DO UPDATE SET enabled = 1`).run(normalized);
  const queued = scanFolder(normalized);
  return { path: normalized, queued };
}

export function removeWatchFolder(path: string) {
  const result = db().prepare("DELETE FROM watch_folders WHERE path = ?").run(path.trim());
  if (!result.changes) throw new Error("Watched folder not found");
  return { removed: path.trim() };
}
