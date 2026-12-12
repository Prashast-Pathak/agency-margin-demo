import { randomUUID } from "node:crypto";
import { db } from "../db.ts";
import { log } from "../log.ts";

const STALE_MINUTES = 5;      // a live holder heartbeats every 60s, so 5 min of silence = dead holder
const HEARTBEAT_MS = 60_000;

/**
 * Cross-process mutex in SQLite with an owner token and heartbeat.
 * Only the owner can release; a crashed holder's lock goes stale and can be taken over.
 * Returns `busy` without running fn if the lock is held.
 */
export async function withLock<T, B>(name: string, fn: () => Promise<T>, busy: B): Promise<T | B> {
  const d = db();
  const owner = randomUUID();
  d.prepare(`DELETE FROM job_locks WHERE name = ? AND locked_at < datetime('now', '-${STALE_MINUTES} minutes')`).run(name);
  const got = d.prepare("INSERT OR IGNORE INTO job_locks (name, locked_at, owner) VALUES (?, datetime('now'), ?)").run(name, owner);
  if (Number(got.changes) === 0) return busy;
  const hb = setInterval(() => {
    try {
      const r = d.prepare("UPDATE job_locks SET locked_at = datetime('now') WHERE name = ? AND owner = ?").run(name, owner);
      if (Number(r.changes) === 0) log.warn("lock lost", { name });
    } catch (e) { log.error("lock heartbeat failed", { name, err: String(e) }); }
  }, HEARTBEAT_MS);
  hb.unref();
  try { return await fn(); }
  finally {
    clearInterval(hb);
    try { d.prepare("DELETE FROM job_locks WHERE name = ? AND owner = ?").run(name, owner); }
    catch (e) { log.error("lock release failed", { name, err: String(e) }); }
  }
}
