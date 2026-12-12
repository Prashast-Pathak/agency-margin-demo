// CLI entry for running jobs from system cron / k8s CronJob instead of the in-process scheduler.
import { syncAll } from "../sync.ts";
import { refreshAllTokens } from "../oauth.ts";
import { runAggregation } from "../engine.ts";
import { generateBrief } from "../brief.ts";

const job = process.argv[2];
const jobs: Record<string, () => Promise<unknown> | unknown> = {
  sync: async () => { const r = await syncAll("poll"); runAggregation(); return r; },
  reconcile: async () => { const r = await syncAll("reconcile"); runAggregation(); return r; },
  refresh: refreshAllTokens,
  aggregate: () => runAggregation(process.argv[3]),
  brief: async () => { runAggregation(); return generateBrief(); },
};
if (!jobs[job]) { console.error(`usage: run.ts <${Object.keys(jobs).join("|")}>`); process.exit(2); }
console.log(JSON.stringify(await jobs[job](), null, 2));
