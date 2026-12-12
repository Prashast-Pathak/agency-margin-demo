import { syncAll } from "../sync.ts";
import { refreshAllTokens } from "../oauth.ts";
import { runAggregation } from "../engine.ts";
import { generateBrief } from "../brief.ts";
import { withLock } from "./lock.ts";
import { log } from "../log.ts";
import { sweepStuckEmails } from "../email.ts";
import { backupNow } from "../backup.ts";

type Job = { name: string; due: (d: Date) => boolean; run: () => Promise<unknown> };

const aggregate = () => withLock("aggregate", async () => runAggregation(), null);

// Times are UTC. Each job is lock-guarded so overlapping ticks or multiple processes never double-run.
export const JOBS: Job[] = [
  { name: "incremental-sync", due: (d) => d.getUTCMinutes() % 15 === 0, run: async () => { await syncAll("poll"); await aggregate(); } },
  { name: "email-sweep", due: (d) => d.getUTCMinutes() % 5 === 0, run: sweepStuckEmails },
  { name: "oauth-refresh", due: (d) => (d.getUTCHours() * 60 + d.getUTCMinutes()) % 45 === 0, run: refreshAllTokens },
  { name: "nightly-reconcile", due: (d) => d.getUTCHours() === 2 && d.getUTCMinutes() === 0, run: async () => { await syncAll("reconcile"); await aggregate(); } },
  { name: "weekly-brief", due: (d) => d.getUTCDay() === 1 && d.getUTCHours() === 7 && d.getUTCMinutes() === 5, run: async () => { await aggregate(); return generateBrief(); } },
  { name: "daily-backup", due: (d) => d.getUTCHours() === 3 && d.getUTCMinutes() === 10, run: async () => backupNow() },
];

export function startScheduler() {
  let lastMinute = -1;
  const tick = () => { try { tickInner(); } catch (e) { log.error("scheduler tick failed", { err: String(e) }); } };
  const tickInner = () => {
    const now = new Date();
    const minute = Math.floor(now.getTime() / 60_000);
    if (minute === lastMinute) return;
    lastMinute = minute;
    for (const j of JOBS) {
      if (!j.due(now)) continue;
      withLock(`job:${j.name}`, async () => {
        const t = Date.now();
        try { await j.run(); log.info("job done", { job: j.name, ms: Date.now() - t }); }
        catch (e) { log.error("job failed", { job: j.name, err: String(e) }); }
      }, null).catch((e) => log.error("job lock failed", { job: j.name, err: String(e) }));
    }
  };
  const h = setInterval(tick, 15_000);
  h.unref();
  log.info("scheduler started", { jobs: JOBS.map((j) => j.name) });
  return () => clearInterval(h);
}
