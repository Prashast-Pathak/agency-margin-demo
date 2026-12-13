import { test } from "node:test";
import assert from "node:assert/strict";
process.env.API_TOKEN = "test-token";
process.env.DISABLE_SCHEDULER = "1";
const { openDb, setDb, db } = await import("../src/db.ts");
setDb(openDb(":memory:"));
const { computeClient, runAggregation } = await import("../src/engine.ts");
const { getWorkspaceMode, setWorkspaceMode } = await import("../src/engine.ts");
const { upsertTimeEntries, reattributeUntagged, validTimeEntry } = await import("../src/ingest.ts");
const { numbersAreGrounded, fillPlaceholders, templateBrief, buildBriefInput } = await import("../src/brief.ts");
const { createApp } = await import("../src/server.ts");
const { getDashboard } = await import("../src/dashboard.ts");
const { getOnboarding, updateOnboarding } = await import("../src/onboarding.ts");
const { recordRawCsv, stageRawCsv, recordRawPayload, stageRawPayload, listReviewItems, approveRawFile, undoRawFile } = await import("../src/staging.ts");
const { createDeliverable, updateDeliverable, listDeliverables } = await import("../src/deliverables.ts");
const { createUser, login, contextFromRequest } = await import("../src/auth.ts");
const { backupNow, listBackups } = await import("../src/backup.ts");
const { restoreBackup } = await import("../src/restore.ts");
const { createAction, listActions, updateAction } = await import("../src/actions.ts");
const { importCsvFeed } = await import("../src/csvFeeds.ts");
const { xlsxToCsv } = await import("../src/xlsx.ts");
const { deflateRawSync } = await import("node:zlib");
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
const { addWatchFolder, enqueueFile, runIntakeJobs } = await import("../src/watcher.ts");

const base = { watchBurnPct: 90, targetMarginPct: 35 };

test("workspace: a fresh database is live and has no KPI values", () => {
  const existing = db();
  const blank = openDb(":memory:");
  setDb(blank);
  try {
    const dashboard = getDashboard("2026-12");
    assert.equal(getWorkspaceMode(), "live");
    assert.equal(dashboard.workspace_mode, "live");
    assert.equal(dashboard.has_approved_data, false);
    assert.deepEqual(dashboard.setup_progress, { completed: 0, total: 8 });
    assert.equal(dashboard.data_completeness, null);
    assert.equal(dashboard.kpis.monthly_retainer_revenue.value, null);
    assert.equal(dashboard.kpis.monthly_retainer_revenue.state, "unavailable");
    assert.deepEqual(dashboard.kpis.monthly_retainer_revenue.missing_sources, ["revenue"]);
    assert.equal(dashboard.kpis.net_delivery_margin.value, null);
  } finally {
    setDb(existing);
    blank.close();
  }
});

test("workspace: demo mode is explicit, never the fresh-db default", () => {
  const existing = db();
  const blank = openDb(":memory:");
  setDb(blank);
  try {
    assert.equal(getWorkspaceMode(), "live");
    setWorkspaceMode("demo");
    assert.equal(getWorkspaceMode(), "demo");
  } finally {
    setDb(existing);
    blank.close();
  }
});

test("workspace: partial approved data never presents missing revenue as zero", () => {
  const existing = db();
  const blank = openDb(":memory:");
  setDb(blank);
  try {
    blank.prepare("INSERT INTO clients (id, name, monthly_retainer_usd, retainer_hours_cap) VALUES ('partial-client','Partial Client',5000,80)").run();
    blank.prepare("INSERT INTO time_entries (client_id, source_system, external_id, hours, billable, hourly_cost_usd, logged_at) VALUES ('partial-client','csv','partial-time',4,1,50,'2026-12-01')").run();
    runAggregation("2026-12");
    const dashboard = getDashboard("2026-12");
    assert.equal(dashboard.has_approved_data, true);
    assert.equal(dashboard.kpis.monthly_retainer_revenue.value, null);
    assert.equal(dashboard.kpis.monthly_retainer_revenue.state, "unavailable");
    assert.deepEqual(dashboard.kpis.monthly_retainer_revenue.missing_sources, ["revenue"]);
    assert.equal(dashboard.kpis.net_delivery_margin.value, null);
    assert.equal(dashboard.kpis.net_delivery_margin.state, "unavailable");
  } finally {
    setDb(existing);
    blank.close();
  }
});

test("workspace: partial approved data is marked provisional when canonical rows are incomplete", () => {
  const existing = db();
  const blank = openDb(":memory:");
  setDb(blank);
  try {
    blank.prepare("INSERT INTO clients (id, name, monthly_retainer_usd, retainer_hours_cap) VALUES ('provisional-client','Provisional Client',5000,80)").run();
    blank.prepare("INSERT INTO time_entries (client_id, source_system, external_id, hours, billable, hourly_cost_usd, logged_at) VALUES ('provisional-client','csv','provisional-time',4,1,50,'2026-12-01')").run();
    blank.prepare("INSERT INTO invoices_costs (client_id, revenue_usd, contractor_cost_usd, period_month, source_system, external_id) VALUES ('provisional-client',5000,0,'2026-12','csv','provisional-invoice')").run();
    runAggregation("2026-12");
    const dashboard = getDashboard("2026-12");
    assert.equal(dashboard.kpis.net_delivery_margin.state, "provisional");
  } finally {
    setDb(existing);
    blank.close();
  }
});

test("onboarding: persists explicit setup decisions without inventing client data", () => {
  const existing = db();
  const blank = openDb(":memory:");
  setDb(blank);
  try {
    const first = getOnboarding();
    assert.equal(first.completed, 0);
    assert.equal(first.steps.length, 8);
    const next = updateOnboarding({
      agency_name: "Example Studio", owner_name: "Owner", currency: "USD", timezone: "UTC",
      clients: [{ name: "Known Client", billing_model: "retainer", fee: 5000, hours_cap: 80 }],
      team_members: [{ name: "Aisha", role: "QA", salary: 120000 }],
      deliverables: [{ client_name: "Known Client", name: "Launch", scope_hours: 40, due_date: "2026-12-20" }],
      source_answers: { time: "Harvest", project: "ClickUp", invoices: "QuickBooks", cadence: "Weekly Monday", local_only: true, approver: "Owner" },
    });
    assert.equal(next.steps.find((s) => s.id === "profile")?.done, true);
    assert.equal(next.steps.find((s) => s.id === "locale")?.done, true);
    assert.equal(next.steps.find((s) => s.id === "clients")?.done, true);
    assert.equal(next.steps.find((s) => s.id === "team")?.done, true);
    assert.equal(next.steps.find((s) => s.id === "deliverables")?.done, true);
    assert.equal(next.values.clients[0].name, "Known Client");
    assert.equal(next.values.source_answers.time, "Harvest");
    blank.prepare("UPDATE clients SET monthly_retainer_usd = 7777, monthly_retainer_cents = 777700 WHERE name = 'Known Client'").run();
    updateOnboarding({ owner_name: 'New owner' });
    assert.equal((blank.prepare("SELECT monthly_retainer_cents FROM clients WHERE name = 'Known Client'").get() as any).monthly_retainer_cents, 777700);
    assert.equal((blank.prepare("SELECT COUNT(*) AS n FROM clients").get() as any).n, 1);
    assert.equal((blank.prepare("SELECT COUNT(*) AS n FROM deliverables").get() as any).n, 1);
    assert.equal((blank.prepare("SELECT COUNT(*) AS n FROM user_cost_rates").get() as any).n, 1);
  } finally {
    setDb(existing);
    blank.close();
  }
});

test("staging: rejection preserves evidence, closes review, and refuses approved files", async () => {
  const { rejectRawFile } = await import('../src/staging.ts');
  const { readFileSync } = await import('node:fs');
  const previous = db();
  const isolated = openDb(':memory:');
  setDb(isolated);
  try {
    const csv = 'project_id,hours\nrejection-case,4';
    const raw = recordRawCsv(csv, 'rejection.csv', 'reviewer');
    stageRawCsv(raw.id, csv);
    const path = (isolated.prepare('SELECT stored_path FROM raw_files WHERE id = ?').get(raw.id) as any).stored_path;
    const evidence = readFileSync(path);
    rejectRawFile(raw.id, 'reviewer');
    assert.deepEqual(readFileSync(path), evidence);
    assert.equal(listReviewItems().length, 0);
    assert.equal((isolated.prepare('SELECT status FROM staging_rows').get() as any).status, 'rejected');
    assert.equal((isolated.prepare("SELECT decided_by FROM review_items WHERE decision = 'rejected'").get() as any).decided_by, 'reviewer');
    assert.throws(() => rejectRawFile(raw.id, 'reviewer'), /No pending/);
    isolated.prepare("UPDATE raw_files SET status = 'approved' WHERE id = ?").run(raw.id);
    assert.throws(() => rejectRawFile(raw.id, 'reviewer'), /Only pending/);
  } finally { setDb(previous); isolated.close(); }
});

test("raw evidence fingerprints distinguish changed line endings and preserve exact text", async () => {
  const { createHash } = await import('node:crypto');
  const { readFileSync } = await import('node:fs');
  const { unseal } = await import('../src/crypto.ts');
  const previous = db(); const isolated = openDb(':memory:'); setDb(isolated);
  try {
    const csv = 'name,hours\r\nExact evidence,2\r\n';
    const raw = recordRawCsv(csv, 'exact.csv', 'test');
    assert.equal(raw.sha256, createHash('sha256').update(csv).digest('hex'));
    const stored = isolated.prepare('SELECT stored_path FROM raw_files WHERE id = ?').get(raw.id) as any;
    assert.equal(unseal(readFileSync(stored.stored_path, 'utf8')), csv);
    const changed = recordRawCsv(csv.replace(/\r\n/g, '\n'), 'changed.csv', 'test');
    assert.notEqual(changed.id, raw.id);
    assert.equal(recordRawCsv(csv, 'copy.csv', 'test').duplicate, true);
  } finally { setDb(previous); isolated.close(); }
});

test("staging: duplicate evidence is ignored, approval closes review, undo supersedes canonical rows", () => {
  const existing = db();
  const blank = openDb(":memory:");
  setDb(blank);
  try {
    const csv = "project_id,user_id,hours,billable,hourly_cost_usd,logged_at\np1,alex,2,true,50,2026-12-01\n";
    const raw = recordRawCsv(csv, "review.csv", "tester");
    const staged = stageRawCsv(raw.id, csv);
    assert.equal(staged.rows, 1);
    assert.equal(listReviewItems().length, 1);
    assert.equal(recordRawCsv(csv, "review-again.csv", "tester").duplicate, true);
    approveRawFile(raw.id, "tester");
    assert.equal(listReviewItems().length, 0);
    blank.prepare("INSERT INTO time_entries (source_system, external_id, hours, billable, hourly_cost_usd, logged_at, raw_file_id, staging_row_id) VALUES ('csv','staged-1',2,1,50,'2026-12-01',?,?)").run(raw.id, 1);
    undoRawFile(raw.id, "tester");
    const row = blank.prepare("SELECT deleted, superseded FROM time_entries WHERE external_id='staged-1'").get() as any;
    assert.equal(row.deleted, 1);
    assert.equal(row.superseded, 1);
  } finally {
    setDb(existing);
    blank.close();
  }
});

test("staging: undo restores a canonical row replaced by a later approved file", () => {
  const existing = db();
  const blank = openDb(":memory:");
  setDb(blank);
  try {
    const first = recordRawCsv("project_id,user_id,hours,billable,hourly_cost_usd,logged_at\np1,alex,2,true,50,2026-12-01\n", "first.csv", "tester");
    const second = recordRawCsv("project_id,user_id,hours,billable,hourly_cost_usd,logged_at\np1,alex,7,true,75,2026-12-01\n", "second.csv", "tester");
    blank.prepare("INSERT INTO time_entries (source_system, external_id, hours, billable, hourly_cost_usd, logged_at, raw_file_id, deleted, superseded) VALUES ('csv','csv:stable',2,1,50,'2026-12-01',?,0,0)").run(first.id);
    blank.prepare("INSERT INTO canonical_history (entity_type, entity_id, raw_file_id, previous_json) VALUES ('time_entry','1',?,?)").run(second.id, JSON.stringify(blank.prepare("SELECT * FROM time_entries WHERE id = 1").get()));
    blank.prepare('UPDATE time_entries SET hourly_cost_cents = 7500 WHERE id = 1').run();
    blank.prepare("UPDATE time_entries SET hours = 7, hourly_cost_usd = 75, raw_file_id = ?, superseded = 0 WHERE id = 1").run(second.id);
    undoRawFile(second.id, "tester");
    const row = blank.prepare("SELECT hours, hourly_cost_usd, raw_file_id, deleted, superseded FROM time_entries WHERE id = 1").get() as any;
    assert.deepEqual({ ...row }, { hours: 2, hourly_cost_usd: 50, raw_file_id: first.id, deleted: 0, superseded: 0 });
    assert.equal((blank.prepare('SELECT hourly_cost_cents FROM time_entries WHERE id = 1').get() as any).hourly_cost_cents, 5000);
    blank.prepare("UPDATE time_entries SET hours = 9, raw_file_id = ? WHERE id = 1").run(first.id);
    undoRawFile(second.id, 'tester');
    assert.equal((blank.prepare('SELECT hours FROM time_entries WHERE id = 1').get() as any).hours, 9);
  } finally {
    setDb(existing);
    blank.close();
  }
});

test("deliverables: validates scope and exposes risk from linked client effort", () => {
  const existing = db();
  const blank = openDb(":memory:");
  setDb(blank);
  try {
    blank.prepare("INSERT INTO clients (id, name, monthly_retainer_usd, retainer_hours_cap) VALUES ('del-client','Delivery Client',10000,100)").run();
    const item = createDeliverable({ client_id: "del-client", name: "Launch report", scope_hours: 10, due_date: "2020-01-01" }, "tester");
    const task = blank.prepare("INSERT INTO tasks (client_id, name, source_system, external_id) VALUES ('del-client','Launch task','csv','del-task')").run();
    blank.prepare("UPDATE tasks SET deliverable_id = ? WHERE id = ?").run(item.id, Number(task.lastInsertRowid));
    blank.prepare("INSERT INTO time_entries (client_id, task_id, source_system, external_id, hours, billable, hourly_cost_usd, logged_at) VALUES ('del-client',?, 'csv','del-time',12,1,50,'2026-12-01')").run(Number(task.lastInsertRowid));
    const linked = listDeliverables("del-client")[0];
    assert.equal(linked.hours_used, 12);
    assert.equal(linked.hours_remaining, -2);
    assert.equal(linked.risk, "at_risk");
    const updated = updateDeliverable(item.id, { status: "done" }, "tester");
    assert.equal(updated.status, "done");
    assert.equal(listDeliverables("del-client").length, 1);
  } finally {
    setDb(existing);
    blank.close();
  }
});

test("actions: open work is auditable and can be resolved", () => {
  const created = createAction({ subject_type: "deliverable", subject_id: "del-1", kind: "change_order", note: "Confirm scope", include_in_close: true, recovered_cents: 125000 }, "tester") as any;
  assert.equal(listActions("open").length, 1);
  const assigned = updateAction(created.id, { owner: 'Elena', due_date: '2026-12-18' }) as any;
  assert.equal(assigned.owner, 'Elena');
  assert.equal(assigned.due_date, '2026-12-18');
  assert.throws(() => updateAction(created.id, { due_date: '2026-02-30' }), /Invalid due_date/);
  assert.equal((updateAction(created.id, { due_date: '' }) as any).due_date, null);
  const done = updateAction(created.id, { status: "done" }, "tester") as any;
  assert.equal(done.status, "done");
  assert.equal(done.recovered_cents, 125000);
  assert.equal(listActions("open").length, 0);
  assert.ok((db().prepare("SELECT 1 FROM audit_log WHERE entity_type = 'action' AND entity_id = ? AND action = 'update'").get(created.id)));
});

test("csv feeds: revenue and task files use the same validated promotion path", () => {
  const d = db();
  d.prepare("INSERT OR IGNORE INTO clients (id, name, monthly_retainer_usd, retainer_hours_cap) VALUES ('feed-client','Feed Client',1000,10)").run();
  const revenue = importCsvFeed("external_id,client_id,revenue_usd,period_month\ninv-1,feed-client,1250.50,2026-12", "revenue");
  const tasks = importCsvFeed("external_id,client_id,name,status,in_scope\ntask-1,feed-client,Launch,open,true", "tasks");
  assert.equal(revenue.imported, 1);
  assert.equal(tasks.imported, 1);
  const invoice = d.prepare("SELECT revenue_usd, revenue_cents FROM invoices_costs WHERE external_id = 'inv-1'").get() as any;
  assert.equal(invoice.revenue_usd, 1250.5); assert.equal(invoice.revenue_cents, 125050);
  assert.equal((d.prepare("SELECT name FROM tasks WHERE external_id = 'task-1'").get() as any).name, "Launch");
});

test("CSV multiline task records stay intact through staging and promotion", () => {
  const existingDb = db();
  const isolated = openDb(':memory:'); setDb(isolated);
  try {
    isolated.prepare("INSERT INTO clients (id,name) VALUES ('csv-multiline','CSV Client')").run();
    const csv = '\uFEFFexternal_id,client_id,name,status,in_scope\r\nml-1,csv-multiline,"Launch, phase one\r\nInclude ""QA""",open,true\r\n';
    const raw = recordRawCsv(csv, 'multiline.csv', 'tester', 'tasks');
    assert.equal(stageRawCsv(raw.id, csv).rows, 1);
    const result = importCsvFeed(csv, 'tasks', { raw_file_id: raw.id });
    assert.equal(result.imported, 1);
    assert.equal(result.skipped, 0);
    assert.equal((isolated.prepare('SELECT name FROM tasks').get() as any).name, 'Launch, phase one\r\nInclude "QA"');
    assert.ok((isolated.prepare('SELECT original_json FROM staging_rows').get() as any).original_json.includes('phase one'));
  } finally { setDb(existingDb); isolated.close(); }
});

test("xlsx intake: reads values without executing macros", () => {
  const local = (name: string, text: string) => { const body = deflateRawSync(Buffer.from(text)); const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(8, 8); h.writeUInt32LE(body.length, 18); h.writeUInt32LE(Buffer.byteLength(text), 22); h.writeUInt16LE(Buffer.byteLength(name), 26); return Buffer.concat([h, Buffer.from(name), body]); };
  const xlsx = Buffer.concat([local("xl/sharedStrings.xml", "<sst><si><t>Client</t></si><si><t>Hours</t></si><si><t>Apex</t></si></sst>"), local("xl/worksheets/sheet1.xml", '<worksheet><sheetData><row><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row><c r="A2" t="s"><v>2</v></c><c r="B2"><v>4</v></c></row></sheetData></worksheet>')]);
  assert.equal(xlsxToCsv(xlsx), "Client,Hours\nApex,4");
  assert.throws(() => xlsxToCsv(Buffer.concat([local("vbaProject.bin", "macro"), local("xl/worksheets/sheet1.xml", "<worksheet/>\n")])), /Macros are not allowed/);
});

test("watcher: validates a local folder and processes each stable file once", () => {
  const existing = db();
  const blank = openDb(":memory:");
  setDb(blank);
  const folder = join(tmpdir(), `marginbrief-watch-${Date.now()}`);
  mkdirSync(folder, { recursive: true });
  try {
    assert.throws(() => addWatchFolder("relative/path"), /absolute/);
    assert.equal(addWatchFolder(folder).path, folder);
    const file = join(folder, "weekly-time.csv");
    writeFileSync(file, "project_id,user_id,hours,billable,hourly_cost_usd,logged_at\np1,u1,2,true,50,2026-12-01\n");
    assert.ok(enqueueFile(file));
    assert.deepEqual(runIntakeJobs(), { succeeded: 1, failed: 0 });
    assert.equal((blank.prepare("SELECT status FROM intake_jobs").get() as any).status, "succeeded");
    assert.equal((blank.prepare("SELECT status FROM raw_files").get() as any).status, "staged");
    assert.equal((blank.prepare("SELECT source_profile_id FROM raw_files").get() as any).source_profile_id != null, true);
    assert.deepEqual(runIntakeJobs(), { succeeded: 0, failed: 0 });
  } finally {
    setDb(existing);
    blank.close();
  }
});

test("auth: scrypt account creates a session context with a role and rejects bad passwords", () => {
  const existing = db();
  const blank = openDb(":memory:");
  setDb(blank);
  try {
    createUser("owner", "correct horse battery staple", "owner");
    assert.equal(login("owner", "wrong password"), null);
    const session = login("owner", "correct horse battery staple");
    assert.ok(session?.token);
    assert.equal(session?.user.role, "owner");
    const req = { headers: { cookie: `mb_session=${session!.token}` } } as any;
    assert.equal(contextFromRequest(req, "").role, "owner");
  } finally {
    setDb(existing);
    blank.close();
  }
});

test("backup: VACUUM snapshot is sealed and listed without raw business rows in the manifest", () => {
  const result = backupNow();
  assert.match(result.database, /\.sqlite\.sealed$/);
  assert.ok(listBackups().some((item) => item.name === result.database));
  assert.equal(typeof result.raw_files, "number");
  const target = `/private/tmp/marginbrief-restore-${Date.now()}.db`;
  const restored = restoreBackup(result.database, true, target, `/private/tmp/marginbrief-restore-raw-${Date.now()}`);
  assert.equal(restored.integrity, "ok");
});

test("api auth: viewer sessions can read but cannot mutate settings and must send CSRF", async () => {
  const existing = db();
  const blank = openDb(":memory:");
  setDb(blank);
  const srv = createApp().listen(0);
  const url = `http://127.0.0.1:${(srv.address() as any).port}`;
  try {
    createUser("viewer", "correct horse battery staple", "viewer");
    const session = login("viewer", "correct horse battery staple")!;
    const cookie = `mb_session=${session.token}`;
    assert.equal((await fetch(`${url}/api/dashboard`, { headers: { cookie } })).status, 200);
    blank.prepare("INSERT INTO user_cost_rates (source_system, user_id, hourly_cost_usd) VALUES ('csv','private-person',123)").run();
    const settings = await (await fetch(`${url}/api/settings`, { headers: { cookie } })).json();
    assert.equal(settings.loaded_rates, undefined);
    updateOnboarding({ team_members: [{ name: 'Private Person', salary: 120000, hourly_cost: 98 }] });
    const onboarding = await (await fetch(`${url}/api/onboarding`, { headers: { cookie } })).json();
    assert.deepEqual(onboarding.values.team_members, []);
    createUser('delivery-test', 'correct horse battery staple', 'delivery_lead');
    const delivery = login('delivery-test', 'correct horse battery staple')!;
    const deliveryHeaders = { cookie: `mb_session=${delivery.token}`, 'x-csrf-token': delivery.csrf_token, 'content-type': 'application/json' };
    assert.equal((await fetch(`${url}/api/onboarding`, { method: 'POST', headers: deliveryHeaders, body: JSON.stringify({ team_members: [] }) })).status, 403);
    const saved = await fetch(`${url}/api/onboarding`, { method: 'POST', headers: deliveryHeaders, body: JSON.stringify({ agency_name: 'Allowed update' }) });
    assert.equal(saved.status, 200);
    assert.deepEqual((await saved.json()).values.team_members, []);
    assert.equal(getOnboarding().values.team_members.length, 1);
    assert.equal((await fetch(`${url}/api/settings`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ target_margin: 40 }) })).status, 403);
    assert.equal((await fetch(`${url}/api/settings`, { method: "POST", headers: { cookie, "x-csrf-token": session.csrf_token, "content-type": "application/json" }, body: JSON.stringify({ target_margin: 40 }) })).status, 403);
  } finally {
    await new Promise<void>((resolve) => srv.close(() => resolve()));
    setDb(existing);
    blank.close();
  }
});

test("engine: over-scope client reproduces demo figures", () => {
  const m = computeClient({ retainer_usd: 52000, hours_cap: 160, hours_used: 186, labor_cost_usd: 40872, contractor_cost_usd: 0, overage_rate_usd: 175 }, base);
  assert.equal(m.status, "Over-Scope");
  assert.equal(m.overage_hours, 26);
  assert.equal(m.unbilled_overage_usd, 4550);
  assert.equal(m.net_margin_pct, 21.4);
});

test("engine: watch on burn threshold, healthy otherwise, zero-cap/zero-revenue safe", () => {
  assert.equal(computeClient({ retainer_usd: 42000, hours_cap: 180, hours_used: 166, labor_cost_usd: 29400, contractor_cost_usd: 0, overage_rate_usd: 175 }, base).status, "Watch");
  assert.equal(computeClient({ retainer_usd: 48000, hours_cap: 150, hours_used: 124, labor_cost_usd: 27840, contractor_cost_usd: 0, overage_rate_usd: 175 }, base).status, "Healthy");
  const z = computeClient({ retainer_usd: 0, hours_cap: 0, hours_used: 0, labor_cost_usd: 0, contractor_cost_usd: 0, overage_rate_usd: 175 }, base);
  assert.equal(z.net_margin_pct, 0); assert.equal(z.status, "Healthy");
  assert.equal(computeClient({ retainer_usd: 10000, hours_cap: 100, hours_used: 50, labor_cost_usd: 8000, contractor_cost_usd: 0, overage_rate_usd: 175 }, base).status, "Watch"); // margin 20% < 25%
});

test("engine: no float drift on money", () => {
  const m = computeClient({ retainer_usd: 0.3, hours_cap: 10, hours_used: 1, labor_cost_usd: 0.1, contractor_cost_usd: 0.2, overage_rate_usd: 175 }, base);
  assert.equal(m.loaded_cost, 0.3);
});

test("ingest: upserts are idempotent and untagged entries are re-attributed", () => {
  const d = db();
  d.prepare("INSERT INTO clients (id, name, monthly_retainer_usd, retainer_hours_cap) VALUES ('c1','C1',10000,10)").run();
  const row = { source_system: "harvest", external_id: "e1", project_id: "p1", user_id: "u", hours: 4, billable: true, hourly_cost_usd: 50, logged_at: new Date().toISOString().slice(0, 10) };
  upsertTimeEntries([row]); upsertTimeEntries([row]); assert.deepEqual(upsertTimeEntries([{ ...row, hours: 5 }]), { accepted: 1, skipped: 0 });
  const all = d.prepare("SELECT * FROM time_entries").all() as any[];
  assert.equal(all.length, 1); assert.equal(all[0].hours, 5); assert.equal(all[0].hourly_cost_cents, 5000); assert.equal(all[0].client_id, null); assert.equal(all[0].is_tagged, 0);
  let p = runAggregation().portfolio;
  assert.equal(p.data_completeness_pct, 0); assert.equal(p.untagged_entries, 1);
  d.prepare("INSERT INTO client_mappings VALUES ('harvest','p1','c1')").run();
  assert.equal(reattributeUntagged(), 1);
  p = runAggregation().portfolio;
  assert.equal(p.data_completeness_pct, 100);
});

test("ingest: fallback cost rate used when source has none", () => {
  db().prepare("INSERT INTO user_cost_rates (source_system, user_id, hourly_cost_usd, hourly_cost_cents) VALUES ('toggl','tu',60,6000)").run();
  upsertTimeEntries([{ source_system: "toggl", external_id: "t1", project_id: null, user_id: "tu", hours: 1, billable: true, hourly_cost_usd: null, logged_at: "2026-01-01" }]);
  const rateRow = db().prepare("SELECT hourly_cost_usd, hourly_cost_cents FROM time_entries WHERE external_id='t1'").get() as any;
  assert.equal(rateRow.hourly_cost_usd, 60); assert.equal(rateRow.hourly_cost_cents, 6000);
});

test("ingest: rejects impossible dates and malformed source names", () => {
  const base = { source_system: "harvest", external_id: "date-check", hours: 1, billable: true, hourly_cost_usd: 10 };
  assert.equal(validTimeEntry({ ...base, logged_at: "2026-02-30" }), false);
  assert.equal(validTimeEntry({ ...base, source_system: "Harvest API" , logged_at: "2026-02-28" }), false);
  assert.equal(validTimeEntry({ ...base, logged_at: "2026-02-28" }), true);
});

test("brief: LLM may only reference figures via placeholders; any number of its own is rejected", () => {
  const input = { anomalies: [{ client: "Apex SaaS", net_margin_pct: 21.4, unbilled_overage_usd: 4550, overage_hours: 26 }], portfolio: { net_margin_pct: 34.2 } };
  const ok = "{{anomalies.0.client}} is {{anomalies.0.overage_hours}} over cap; margin {{anomalies.0.net_margin_pct}} with {{anomalies.0.unbilled_overage_usd}} unbilled.";
  assert.ok(numbersAreGrounded(ok, input));
  assert.equal(fillPlaceholders(ok, input), "Apex SaaS is 26 hrs over cap; margin 21.4% with $4,550 unbilled.");
  for (const bad of ["Acme owes USD {{anomalies.0.overage_hours}}", "Acme owes 4550 dollars", "Overage of €4550", "Acme lost a grand",
    "fourteen-fold rise", "Unbilled: 1e6", "Margin fell 40pct", "margin at-21.4%", "a 10-minute call", "lost thirty clients",
    "{{anomalies.0.nope}} missing field", "{{anomalies.5.client}} out of range", "five thousand dollars", "a couple of extra sprints"]) {
    assert.ok(!numbersAreGrounded(bad, input), bad);
  }
});

test("brief: input contains only aggregates and template is deterministic", () => {
  const { _email_client_id, ...input } = buildBriefInput();
  const s = JSON.stringify(input);
  assert.ok(!/external_id|user_id|hourly_cost/.test(s));
  assert.deepEqual(templateBrief(input, _email_client_id), templateBrief(input, _email_client_id));
});

test("api: auth, dashboard shape, approve-email validation", async () => {
  const srv = createApp().listen(0);
  const url = `http://127.0.0.1:${(srv.address() as any).port}`;
  const H = { authorization: "Bearer test-token", "content-type": "application/json" };
  try {
    const health = await fetch(`${url}/api/health`);
    assert.equal(health.status, 200);
    assert.equal((await health.json()).ok, true);
    const ready = await fetch(`${url}/api/ready`);
    assert.equal(ready.status, 200);
    assert.equal((await ready.json()).checks.database, "ok");
    assert.equal((await fetch(`${url}/api/dashboard`)).status, 401);
    const dash = await (await fetch(`${url}/api/dashboard`, { headers: H })).json();
    assert.match((await fetch(`${url}/api/dashboard`, { headers: H })).headers.get("x-request-id") ?? "", /^[0-9a-f-]{36}$/);
    for (const k of ["sync_health", "data_completeness", "kpis", "clients", "brief"]) assert.ok(k in dash, k);
    const quality = await (await fetch(`${url}/api/data-quality?period=2026-12`, { headers: H })).json();
    assert.ok(["ready", "needs_review"].includes(quality.status));
    assert.ok("time" in quality && "invoices" in quality && "sources" in quality);
    assert.equal((await fetch(`${url}/api/dashboard?period=bad`, { headers: H })).status, 400);
    const bad = await fetch(`${url}/api/brief/approve-email`, { method: "POST", headers: H, body: JSON.stringify({ to: "a@b.co, c@d.co", subject: "x", body: "y", approved_by: "me" }) });
    assert.equal(bad.status, 400);
    const noApprover = await fetch(`${url}/api/brief/approve-email`, { method: "POST", headers: H, body: JSON.stringify({ to: "a@b.co", subject: "x", body: "y" }) });
    assert.equal(noApprover.status, 400);
    const ok = (await fetch(`${url}/api/brief/approve-email`, { method: "POST", headers: H, body: JSON.stringify({ to: "a@b.co", subject: "Scope", body: "Hi", approved_by: "owner" }) }));
    assert.equal(ok.status, 400); // idempotency_key is required
    const sent = await (await fetch(`${url}/api/brief/approve-email`, { method: "POST", headers: H, body: JSON.stringify({ idempotency_key: "api-key-0001", to: "a@b.co", subject: "Scope", body: "Hi", approved_by: "owner" }) })).json();
    assert.equal(sent.status, "logged");
    const reuse = await fetch(`${url}/api/brief/approve-email`, { method: "POST", headers: H, body: JSON.stringify({ idempotency_key: "api-key-0001", to: "evil@x.co", subject: "Scope", body: "Hi", approved_by: "owner" }) });
    assert.equal(reuse.status, 409);
    // bad-token spam from one IP must not lock out the valid token
    for (let i = 0; i < 40; i++) await fetch(`${url}/api/dashboard`, { headers: { authorization: "Bearer wrong" } });
    assert.equal((await fetch(`${url}/api/dashboard`, { headers: { authorization: "Bearer wrong" } })).status, 429);
    assert.equal((await fetch(`${url}/api/dashboard`, { headers: H })).status, 200); // valid token unaffected
    assert.equal((await fetch(`${url}/api/integrations/nope/reconnect`, { method: "POST", headers: H })).status, 404);
    assert.equal((await fetch(`${url}/api/integrations/harvest/reconnect`, { method: "POST", headers: H })).status, 400); // not configured
    const cb = await fetch(`${url}/api/integrations/harvest/callback?code=x&state=forged`, { redirect: "manual" });
    assert.equal(cb.status, 302); // forged state never connects; generic redirect, no upstream error text
    assert.match(cb.headers.get("location") ?? "", /integration_error=harvest/);
    assert.equal((db().prepare("SELECT COUNT(*) n FROM oauth_tokens WHERE provider='harvest' AND status='Connected'").get() as any).n, 0);
  } finally { srv.close(); }
});

test("auth: repeated login failures are rate-limited", async () => {
  const srv = createApp().listen(0);
  const url = `http://127.0.0.1:${(srv.address() as any).port}`;
  try {
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) {
      statuses.push((await fetch(`${url}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "nobody", password: "wrong-password" }) })).status);
    }
    assert.ok(statuses.includes(429));
  } finally { srv.close(); }
});

// ---------- regression tests for adversarial-review findings ----------
const { approveAndSend } = await import("../src/email.ts");
const { getAccessToken, storeTokens, getTokenRow } = await import("../src/oauth.ts");
const { CONNECTORS } = await import("../src/connectors/index.ts");
const { HttpError, AuthRevokedError, pageGuard, withDeadline, request } = await import("../src/connectors/http.ts");
const { tombstoneTimeWindow, tombstoneInvoices, upsertInvoicesCosts, upsertTasks } = await import("../src/ingest.ts");
const { withLock } = await import("../src/jobs/lock.ts");
const { syncProvider, connectedProviders } = await import("../src/sync.ts");

test("email: concurrent double-submit with one idempotency key sends exactly once", async () => {
  const e = { idempotency_key: "key-abcdef-1", to: "a@b.co", subject: "S", body: "B", approved_by: "owner" };
  const [a, b, c] = await Promise.all([approveAndSend(e), approveAndSend(e), approveAndSend(e)]);
  assert.equal([a, b, c].filter((r) => !r.duplicate).length, 1);
  assert.equal((db().prepare("SELECT COUNT(*) n FROM email_log WHERE idempotency_key = 'key-abcdef-1'").get() as any).n, 1);
});

function fakeOAuth(provider: string, refresh: (rt: string) => Promise<any>) {
  const real = CONNECTORS[provider];
  CONNECTORS[provider] = { ...real, usesOAuth: true, refresh, fetchSince: async () => ({}) };
  return () => { CONNECTORS[provider] = real; };
}

test("oauth: concurrent refreshes of a rotating token run once and stay Connected", async () => {
  let calls = 0;
  const restore = fakeOAuth("xero", async (rt) => {
    calls++; await new Promise((r) => setTimeout(r, 30));
    if (rt !== "rt-1") throw new AuthRevokedError("xero", "invalid_grant"); // rotated tokens are single-use
    return { access_token: "at-2", refresh_token: "rt-2", expires_in: 1800 };
  });
  try {
    storeTokens("xero", { access_token: "at-1", refresh_token: "rt-1", expires_in: 60 }); // expiring => refresh
    const toks = await Promise.all([getAccessToken("xero"), getAccessToken("xero"), getAccessToken("xero")]);
    assert.deepEqual(toks, ["at-2", "at-2", "at-2"]);
    assert.equal(calls, 1);
    assert.equal(getTokenRow("xero")!.status, "Connected");
  } finally { restore(); }
});

test("oauth: a transient 503 on refresh is retried later, never a permanent disconnect", async () => {
  let fail = true;
  const restore = fakeOAuth("quickbooks", async () => {
    if (fail) throw new HttpError(503, "upstream down", "token");
    return { access_token: "qb-2", refresh_token: "qbr-2", expires_in: 3600 };
  });
  try {
    storeTokens("quickbooks", { access_token: "qb-1", refresh_token: "qbr-1", expires_in: 60 });
    await assert.rejects(getAccessToken("quickbooks"));
    assert.equal(getTokenRow("quickbooks")!.status, "Error");
    const r = await syncProvider("quickbooks"); // sync while in Error must not mark Disconnected
    assert.notEqual(getTokenRow("quickbooks")!.status, "Disconnected", JSON.stringify(r));
    fail = false;
    assert.equal(await getAccessToken("quickbooks"), "qb-2");
    assert.equal(getTokenRow("quickbooks")!.status, "Connected");
  } finally { restore(); }
});

test("sync: errored integrations are paused until reconnect", () => {
  const d = db();
  d.prepare("INSERT OR REPLACE INTO oauth_tokens (provider, status) VALUES ('harvest', 'Error')").run();
  assert.equal(connectedProviders().includes("harvest"), false);
  d.prepare("UPDATE oauth_tokens SET status = 'Connected' WHERE provider = 'harvest'").run();
  assert.equal(connectedProviders().includes("harvest"), true);
  d.prepare("DELETE FROM oauth_tokens WHERE provider = 'harvest'").run();
});

test("ingest: malformed rows are skipped, not allowed to block the batch", () => {
  const good = { source_system: "toggl", external_id: "ok-1", user_id: "x", hours: 1, billable: true, hourly_cost_usd: 10, logged_at: "2026-02-01" };
  const r = upsertTimeEntries([good, { ...good, external_id: "bad-1", logged_at: undefined } as any, { ...good, external_id: "bad-2", hours: NaN },
    { ...good, external_id: "bad-3", hours: -1 }, null as any]);
  assert.deepEqual(r, { accepted: 1, skipped: 4 });
  assert.deepEqual(upsertTasks([{ source_system: "asana", external_id: "t", name: undefined } as any]), { accepted: 0, skipped: 1 });
  assert.deepEqual(upsertInvoicesCosts([{ source_system: "xero", external_id: "i", revenue_usd: 1, contractor_cost_usd: 0, period_month: "2026-13" }]), { accepted: 0, skipped: 1 });
});

test("reconcile: entries deleted upstream are tombstoned; truncated responses are refused", () => {
  const mk = (i: number) => ({ source_system: "harvest", external_id: `w${i}`, project_id: null, user_id: "u", hours: 1, billable: true, hourly_cost_usd: 1, logged_at: "2026-03-10" });
  upsertTimeEntries(Array.from({ length: 20 }, (_, i) => mk(i)));
  const live = () => (db().prepare("SELECT COUNT(*) n FROM time_entries WHERE external_id LIKE 'w%' AND deleted = 0").get() as any).n;
  const present = Array.from({ length: 20 }, (_, i) => `w${i}`);
  // Use a window scoped to these rows only
  db().prepare("UPDATE time_entries SET logged_at = '2099-01-01' WHERE external_id LIKE 'w%'").run();
  // window starts the day after fromDate (timezone edge), so pass the day before
  const r1 = tombstoneTimeWindow("harvest", "2098-12-31", present.slice(2));
  assert.deepEqual(r1, { flagged: 2, tombstoned: 0 });             // phase 1: only flagged
  assert.equal(live(), 20);
  db().prepare("UPDATE time_entries SET missing_since = datetime('now','-13 hours') WHERE missing_since IS NOT NULL").run();
  upsertTimeEntries([mk(0)].map((e) => ({ ...e, logged_at: "2099-01-01" })));   // w0 reappears => un-flagged
  const r2 = tombstoneTimeWindow("harvest", "2098-12-31", present.filter((x) => x !== "w1"));
  assert.deepEqual(r2, { flagged: 0, tombstoned: 1 });             // phase 2: only w1 confirmed deleted
  assert.equal(live(), 19);
  assert.throws(() => tombstoneTimeWindow("harvest", "2098-12-31", []), /returned no entries/);
  assert.throws(() => tombstoneTimeWindow("harvest", "2098-12-31", present.slice(10)), /truncated/);
  assert.equal(live(), 19);
  upsertInvoicesCosts([{ source_system: "quickbooks", external_id: "bill:9:1", revenue_usd: 0, contractor_cost_usd: 500, period_month: "2026-03" },
    { source_system: "quickbooks", external_id: "bill:90:1", revenue_usd: 0, contractor_cost_usd: 700, period_month: "2026-03" }]);
  assert.equal(tombstoneInvoices("quickbooks", ["bill:9"]), 1); // must not hit bill:90
  assert.equal((db().prepare("SELECT contractor_cost_usd c FROM invoices_costs WHERE external_id='bill:90:1'").get() as any).c, 700);
});

test("email: failed sends can be retried with the same key; stuck sends are swept, never resent", async () => {
  const { config } = await import("../src/config.ts");
  const { sweepStuckEmails } = await import("../src/email.ts");
  const srv = (await import("node:http")).createServer((_, res) => { calls++; res.writeHead(calls === 1 ? 500 : 200); res.end("x"); }).listen(0);
  let calls = 0;
  config.emailWebhookUrl = `http://127.0.0.1:${(srv.address() as any).port}`;
  try {
    const e = { idempotency_key: "retry-key-1", to: "a@b.co", subject: "S", body: "B", approved_by: "o" };
    assert.equal((await approveAndSend(e)).status, "failed");
    const second = await approveAndSend(e);
    assert.equal(second.status, "sent"); assert.equal(second.duplicate, false);
    assert.equal((await approveAndSend(e)).duplicate, true);       // no third send
    assert.equal(calls, 2);
  } finally { srv.close(); config.emailWebhookUrl = ""; }
  db().prepare("INSERT INTO email_log (idempotency_key, recipient, subject, body, approved_by, status, created_at) VALUES ('stuck-key-1','a@b.co','s','b','o','sending', datetime('now','-10 minutes'))").run();
  assert.equal(await sweepStuckEmails(), 1);
  assert.equal((db().prepare("SELECT status FROM email_log WHERE idempotency_key='stuck-key-1'").get() as any).status, "unknown");
});

test("lock: only the owner releases; a second holder is refused while held", async () => {
  let inner: unknown;
  await withLock("t-lock", async () => {
    inner = await withLock("t-lock", async () => "ran", "busy");
    db().prepare("DELETE FROM job_locks WHERE name = 't-lock' AND owner = 'someone-else'").run();
  }, null);
  assert.equal(inner, "busy");
  assert.equal(db().prepare("SELECT 1 FROM job_locks WHERE name = 't-lock'").get(), undefined);
});

test("pagination guard and sync deadline stop runaway pulls", async () => {
  const more = pageGuard(3);
  assert.ok(more("a")); assert.ok(more("b"));
  assert.throws(() => more("a"), /loop/);
  const g = pageGuard(2); g(1); g(2); assert.throws(() => g(3), /exceeded/);
  await assert.rejects(withDeadline(-1, () => request("http://127.0.0.1:9/never")), /deadline/);
});

test("periods use the agency timezone", async () => {
  const { localDate } = await import("../src/db.ts");
  const { config } = await import("../src/config.ts");
  const prev = config.agencyTz;
  config.agencyTz = "Asia/Kolkata";
  try { assert.equal(localDate("2026-11-30T20:00:00Z"), "2026-12-01"); }
  finally { config.agencyTz = prev; }
});

test("api: POST /api/import/csv validates, upserts idempotently, and aggregates", async () => {
  db().prepare("INSERT OR IGNORE INTO clients (id, name, monthly_retainer_usd, retainer_hours_cap) VALUES ('csv_c1','CSV Client',10000,100)").run();
  const srv = createApp().listen(0);
  const url = `http://127.0.0.1:${(srv.address() as any).port}`;
  const H = { authorization: "Bearer test-token", "content-type": "application/json" };
  try {
    const badCols = await fetch(`${url}/api/import/csv`, { method: "POST", headers: H, body: JSON.stringify({ csv: "project_id,hours\np1,2\n" }) });
    assert.equal(badCols.status, 400);

    const tooMany = "project_id,user_id,hours,billable,hourly_cost_usd,logged_at\n" + "p1,u1,1,true,50,2026-12-01\n".repeat(2001);
    const capRes = await fetch(`${url}/api/import/csv`, { method: "POST", headers: H, body: JSON.stringify({ csv: tooMany }) });
    assert.equal(capRes.status, 400);

    const csv = [
      "project_id,user_id,hours,billable,hourly_cost_usd,logged_at,client_id",
      "proj-a,u1,2.5,true,120,2026-12-01,csv_c1",
      "proj-b,u2,1.5,false,80,2026-12-02,",
      "proj-bad,u3,-5,true,100,2026-12-02,csv_c1",
      "proj-bad2,u4,2,true,100,2026-13-01,csv_c1",
      "proj-bad3,u5,2,true,100,2026-12-02,unknown_client",
    ].join("\n");

    const r1 = await (await fetch(`${url}/api/import/csv`, { method: "POST", headers: H, body: JSON.stringify({ csv }) })).json();
    assert.equal(r1.imported, 2);
    assert.equal(r1.skipped, 3);
    assert.ok(r1.portfolio && typeof r1.portfolio.retainer_revenue_usd === "number");

    // Re-importing the exact same CSV is idempotent (no duplicate rows created)
    const r2 = await (await fetch(`${url}/api/import/csv`, { method: "POST", headers: H, body: JSON.stringify({ csv }) })).json();
    assert.equal(r2.imported, 2);
    assert.equal(r2.skipped, 3);
    const count = (db().prepare("SELECT COUNT(*) n FROM time_entries WHERE source_system = 'csv'").get() as any).n;
    assert.equal(count, 2);
  } finally { srv.close(); }
});

test("api: named source header drift is held while approved data remains untouched", async () => {
  const srv = createApp().listen(0);
  const url = `http://127.0.0.1:${(srv.address() as any).port}`;
  const H = { authorization: "Bearer test-token", "content-type": "application/json" };
  const csv = "project_id,user_id,hours,billable,hourly_cost_usd,logged_at\np1,u1,1,true,50,2026-12-01";
  try {
    const first = await (await fetch(`${url}/api/import/csv`, { method: "POST", headers: H, body: JSON.stringify({ csv, preview: true, source_name: "weekly-time" }) })).json();
    assert.equal(first.held, undefined);
    const changed = "project_id,person,hours,billable,hourly_cost_usd,logged_at\np1,u1,1,true,50,2026-12-01";
    const second = await (await fetch(`${url}/api/import/csv`, { method: "POST", headers: H, body: JSON.stringify({ csv: changed, preview: true, source_name: "weekly-time" }) })).json();
    assert.equal(second.held, true);
    assert.equal(second.structural_drift, true);
    assert.equal((db().prepare("SELECT status FROM raw_files WHERE id = ?").get(second.raw_file_id) as any).status, "held");
  } finally { srv.close(); }
});

test("api: rejected files cannot bypass review through approve, preview, or saved commit", async () => {
  const srv = createApp().listen(0);
  const url = `http://127.0.0.1:${(srv.address() as any).port}`;
  const headers = { authorization: 'Bearer test-token', 'content-type': 'application/json' };
  const csv = 'project_id,user_id,hours,billable,hourly_cost_usd,logged_at\nreject-api-project,reviewer,2,true,50,2026-12-01';
  const post = (path: string, body = {}) => fetch(url + path, { method: 'POST', headers, body: JSON.stringify(body) });
  try {
    const preview = await (await post('/api/import/csv', { csv, preview: true })).json();
    assert.ok(preview.raw_file_id);
    assert.equal((await post(`/api/raw-files/${preview.raw_file_id}/reject`)).status, 200);
    assert.equal((await post(`/api/raw-files/${preview.raw_file_id}/approve`)).status, 409);
    assert.equal((await post('/api/import/csv', { csv, preview: true })).status, 409);
    assert.equal((await post('/api/import/csv', { csv, import_id: preview.import_id })).status, 409);
    assert.equal((db().prepare('SELECT COUNT(*) AS n FROM time_entries WHERE raw_file_id = ?').get(preview.raw_file_id) as any).n, 0);
  } finally { srv.close(); }
});

test("api: approving a review item promotes its sealed raw file", async () => {
  const csv = "project_id,user_id,hours,billable,hourly_cost_usd,logged_at,client_id\nreview-project,reviewer,2,true,50,2026-12-01,feed-client";
  const raw = recordRawCsv(csv, "review-promote.csv", "tester");
  stageRawCsv(raw.id, csv);
  const srv = createApp().listen(0);
  const url = `http://127.0.0.1:${(srv.address() as any).port}`;
  try {
    const response = await fetch(`${url}/api/raw-files/${raw.id}/approve`, { method: "POST", headers: { authorization: "Bearer test-token", "x-csrf-token": "" } });
    assert.equal(response.status, 200);
    assert.equal((db().prepare("SELECT COUNT(*) AS n FROM time_entries WHERE external_id LIKE 'csv:%' AND raw_file_id = ? AND deleted = 0").get(raw.id) as any).n, 1);
  } finally { srv.close(); }
});

test("provider payloads stay staged until approval, then promote with provenance", async () => {
  const payload = { time: [{ source_system: "harvest", external_id: "provider-time-1", project_id: null, user_id: "provider-user", hours: 2, billable: true, hourly_cost_usd: 50, logged_at: "2026-12-01" }], tasks: [], invoices: [] };
  const raw = recordRawPayload(payload, "harvest", "harvest-sync.json", "provider-sync");
  stageRawPayload(raw.id, payload.time, "time");
  assert.equal((db().prepare("SELECT COUNT(*) AS n FROM time_entries WHERE external_id = 'provider-time-1'").get() as any).n, 0);
  const srv = createApp().listen(0);
  const url = `http://127.0.0.1:${(srv.address() as any).port}`;
  try {
    const response = await fetch(`${url}/api/raw-files/${raw.id}/approve`, { method: "POST", headers: { authorization: "Bearer test-token" } });
    assert.equal(response.status, 200);
    const row = db().prepare("SELECT raw_file_id, hours FROM time_entries WHERE external_id = 'provider-time-1'").get() as any;
    assert.equal(row.raw_file_id, raw.id); assert.equal(row.hours, 2);
  } finally { srv.close(); }
});

test("engine: forward-looking pace (80% on Day 9 -> Over-Scope), fixed_fee, and tm", () => {
  const paceRetainer = computeClient(
    { retainer_usd: 50000, hours_cap: 100, hours_used: 80, labor_cost_usd: 20000, contractor_cost_usd: 0, overage_rate_usd: 175, billing_model: "retainer" },
    { watchBurnPct: 90, targetMarginPct: 35, daysElapsed: 9, daysInMonth: 31, period: "2026-12" }
  );
  assert.equal(paceRetainer.burn_pct, 80);
  assert.ok(paceRetainer.projected_burn_pct > 270);
  assert.equal(paceRetainer.status, "Over-Scope");
  assert.equal(paceRetainer.run_out_date, "2026-12-12");
  assert.ok(paceRetainer.projected_unbilled_usd > 0);

  const ff = computeClient(
    { retainer_usd: 40000, hours_cap: 100, hours_used: 60, labor_cost_usd: 15000, contractor_cost_usd: 0, overage_rate_usd: 175, billing_model: "fixed_fee", start_date: "2026-12-01", end_date: "2026-12-31" },
    { watchBurnPct: 90, targetMarginPct: 35, asOfDate: "2026-12-11" }
  );
  assert.equal(ff.budget_pct, 60);
  assert.ok(ff.timeline_pct !== null && ff.timeline_pct > 30 && ff.timeline_pct < 35);
  assert.equal(ff.status, "Over-Scope");

  const tm = computeClient(
    { retainer_usd: 14000, hours_cap: 0, hours_used: 100, labor_cost_usd: 8000, contractor_cost_usd: 0, overage_rate_usd: 175, billing_model: "tm" },
    { watchBurnPct: 90, targetMarginPct: 35 }
  );
  assert.equal(tm.realization_pct, 80);
  assert.equal(tm.status, "Healthy");
});

test("api: csv preview with column_map/client_map, client actions, settings, changelog, and dashboard breakdowns", async () => {
  const d = db();
  d.prepare("INSERT OR IGNORE INTO clients (id, name, monthly_retainer_usd, retainer_hours_cap, billing_model, currency, overage_rate_usd) VALUES ('pilot_c1','Pilot Co',30000,100,'retainer','USD',200)").run();
  const srv = createApp().listen(0);
  const url = `http://127.0.0.1:${(srv.address() as any).port}`;
  const H = { authorization: "Bearer test-token", "content-type": "application/json" };
  try {
    const today = new Date().toISOString().slice(0, 10);
    const customCsv = [
      "Proj,Person,Hrs,Bill,Rate,Date,ClientName",
      `proj-p1,alice,10,yes,,${today},Pilot Co Alias`,
      `proj-p2,bob,5,true,100,${today},Unknown Org`,
    ].join("\n");

    const preview = await (await fetch(`${url}/api/import/csv`, {
      method: "POST", headers: H,
      body: JSON.stringify({
        csv: customCsv,
        preview: true,
        column_map: { project_id: "Proj", user_id: "Person", hours: "Hrs", billable: "Bill", hourly_cost_usd: "Rate", logged_at: "Date", client_id: "ClientName" },
        client_map: { "Pilot Co Alias": "pilot_c1" },
      }),
    })).json();
    assert.equal(preview.preview, true);
    assert.equal(preview.new_count, 1);
    assert.equal(preview.already_imported, 0);
    assert.match(preview.import_id, /^[0-9a-f-]{36}$/);
    assert.equal(preview.error_rows.length, 1);
    assert.deepEqual(preview.unmatched_clients, ["Unknown Org"]);

    const committed = await (await fetch(`${url}/api/import/csv`, {
      method: "POST", headers: H,
      body: JSON.stringify({
        csv: customCsv,
        preview: false,
        import_id: preview.import_id,
        column_map: { project_id: "Proj", user_id: "Person", hours: "Hrs", billable: "Bill", hourly_cost_usd: "Rate", logged_at: "Date", client_id: "ClientName" },
        client_map: { "Pilot Co Alias": "pilot_c1" },
      }),
    })).json();
    assert.equal(committed.imported, 1);
    assert.equal(committed.skipped, 1);

    // alice had no rate => missing_cost_rates_count >= 1
    const dash1 = await (await fetch(`${url}/api/dashboard`, { headers: H })).json();
    assert.ok(dash1.missing_cost_rates_count >= 1);
    assert.ok(dash1.data_as_of && "csv" in dash1.data_as_of && "harvest" in dash1.data_as_of && "qbo" in dash1.data_as_of);
    assert.ok(typeof dash1.month_elapsed_pct === "number");
    assert.ok(dash1.kpis.net_delivery_margin.calc_breakdown);
    const pilotRow = dash1.clients.find((c: any) => c.id === "pilot_c1");
    assert.ok(pilotRow && pilotRow.calc_breakdown && Array.isArray(pilotRow.calc_breakdown.by_person));

    // Settings GET/POST updates thresholds & loaded_rates and backfills missing rate
    const sGet = await (await fetch(`${url}/api/settings`, { headers: H })).json();
    assert.ok(Array.isArray(sGet.missing_users) && sGet.missing_users.includes("alice"));
    const sPost = await (await fetch(`${url}/api/settings`, {
      method: "POST", headers: H,
      body: JSON.stringify({ target_margin: 40, watch_threshold: 85, default_overage_rate: 190, loaded_rates: [{ source_system: "csv", user_id: "alice", hourly_cost_usd: 95 }], actor: "P." }),
    })).json();
    assert.equal(sPost.target_margin, 40);
    assert.equal(sPost.watch_threshold, 85);

    // Client action -> handled_state + changelog
    const act = await (await fetch(`${url}/api/clients/pilot_c1/action`, {
      method: "POST", headers: H,
      body: JSON.stringify({ action: "absorbed", reason: "Strategic renewal", actor: "P." }),
    })).json();
    assert.equal(act.ok, true);
    assert.equal(act.handled_state.action, "absorbed");

    const dash2 = await (await fetch(`${url}/api/dashboard`, { headers: H })).json();
    const pilotAfter = dash2.clients.find((c: any) => c.id === "pilot_c1");
    assert.equal(pilotAfter.handled_state.action, "absorbed");
    assert.equal(pilotAfter.handled_state.actor, "P.");

    const cl = await (await fetch(`${url}/api/changelog`, { headers: H })).json();
    assert.ok(Array.isArray(cl.entries) && cl.entries.length >= 2);
  } finally { srv.close(); }
});

test("engine & dashboard: ignore future-dated entries, null projection under 7 days, trailing pace, and person roles", async () => {
  const { localDate, currentPeriod } = await import("../src/db.ts");
  const { getDashboard } = await import("../src/dashboard.ts");
  const d = db();
  const today = localDate();
  const period = currentPeriod();
  const [y, m] = period.split("-").map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const futureDay = Math.min(daysInMonth, Number(today.slice(8, 10)) + 2);
  const futureDate = `${period}-${String(futureDay).padStart(2, "0")}`;

  d.prepare("INSERT OR IGNORE INTO clients (id, name, monthly_retainer_usd, retainer_hours_cap, billing_model, overage_rate_usd) VALUES ('proj_few','Few Days Co',20000,100,'retainer',175)").run();
  d.prepare("INSERT OR IGNORE INTO client_mappings (source_system, external_ref, client_id) VALUES ('harvest','proj-few','proj_few')").run();

  // Only 3 distinct days of data + 1 future-dated entry (if futureDay > today)
  upsertTimeEntries([
    { source_system: "harvest", external_id: "few-1", project_id: "proj-few", user_id: "Priya Patel (Senior Dev)", hours: 8, billable: true, hourly_cost_usd: 105, logged_at: `${period}-01` },
    { source_system: "harvest", external_id: "few-2", project_id: "proj-few", user_id: "Priya Patel (Senior Dev)", hours: 8, billable: true, hourly_cost_usd: 105, logged_at: `${period}-02` },
    { source_system: "harvest", external_id: "few-3", project_id: "proj-few", user_id: "Sam Rivera (Product Designer)", hours: 6, billable: true, hourly_cost_usd: 75, logged_at: `${period}-03` },
    ...(futureDate > today ? [{ source_system: "harvest", external_id: "few-future", project_id: "proj-few", user_id: "Elena Rostova (Tech Lead)", hours: 50, billable: true, hourly_cost_usd: 120, logged_at: futureDate }] : []),
  ]);

  runAggregation(period);
  const dash = getDashboard(period);
  const few = dash.clients.find((c: any) => c.id === "proj_few");
  assert.ok(few);
  assert.equal(few.hours_used, 22); // future 50h entry excluded
  assert.equal(few.projected_burn_pct, null); // < 7 days of data => null
  assert.ok(Array.isArray(few.top_people) && few.top_people.length === 2);
  assert.equal(few.top_people[0].user_name, "Priya Patel");
  assert.equal(few.top_people[0].role, "Senior Dev");
  assert.equal(few.top_people[0].hourly_cost_usd, 105);
  assert.ok(Array.isArray(dash.kpis?.net_delivery_margin.calc_breakdown.top_people));
  assert.ok(dash.kpis?.net_delivery_margin.calc_breakdown.by_person.some((p: any) => p.user_name === "Priya Patel" && p.role === "Senior Dev"));

  // Trailing pace formula: mtd_hours + trailing_daily_pace * remaining_days_in_month
  const paceProj = computeClient(
    { retainer_usd: 52000, hours_cap: 160, hours_used: 60, labor_cost_usd: 5700, contractor_cost_usd: 0, overage_rate_usd: 175, billing_model: "retainer" },
    { watchBurnPct: 90, targetMarginPct: 35, daysElapsed: 9, daysInMonth: 31, period: "2026-12", trailingDailyPace: 60 / 9, dataDays: 9 }
  );
  assert.equal(paceProj.projected_burn_pct, 129.2);
  assert.equal(paceProj.status, "Over-Scope");
  // projected_eom_cost = 5700 * ((60 + (60/9)*22) / 60) = 5700 * (31/9) = 19633.33
  assert.equal(paceProj.projected_eom_cost, 19633.33);
  assert.equal(paceProj.projected_margin_pct, 62.2);
  assert.equal(paceProj.net_margin_pct, 62.2);
  // mtd_prorated_margin_pct: prorated_rev = 52000 * (9/31) = 15096.77 vs 5700 => 62.2%
  assert.equal(paceProj.mtd_prorated_margin_pct, 62.2);

  // Status uses projected_margin_pct (< targetMarginPct - 10 => Watch even when burn < 90%)
  const lowProjMargin = computeClient(
    { retainer_usd: 20000, hours_cap: 150, hours_used: 35, labor_cost_usd: 4600, contractor_cost_usd: 0, overage_rate_usd: 175, billing_model: "retainer" },
    { watchBurnPct: 90, targetMarginPct: 35, daysElapsed: 9, daysInMonth: 31, period: "2026-12", trailingDailyPace: 35 / 9, dataDays: 9 }
  );
  // projected_eom_cost = 4600 * 31/9 = 15844.44 => projected_margin_pct = 20.8% (< 25% => Watch)
  assert.equal(lowProjMargin.projected_margin_pct, 20.8);
  assert.equal(lowProjMargin.status, "Watch");

  // Fixed-fee client: mtd_prorated_margin_pct must be null
  const fixedClient = computeClient(
    { retainer_usd: 15000, hours_cap: 120, hours_used: 36, labor_cost_usd: 3420, contractor_cost_usd: 0, overage_rate_usd: 0, billing_model: "fixed_fee", start_date: "2026-11-15", end_date: "2027-01-15" },
    { watchBurnPct: 90, targetMarginPct: 35, daysElapsed: 9, daysInMonth: 31, period: "2026-12", asOfDate: "2026-12-09", dataDays: 9 }
  );
  assert.equal(fixedClient.mtd_prorated_margin_pct, null);
  assert.equal(dash.kpis?.net_delivery_margin.calc_breakdown.mtd_note, "MTD pro-rated margin excludes fixed-fee projects (tracked on lifetime margin).");

  // Portfolio mtd_prorated_margin_pct excludes fixed_fee clients
  d.prepare("INSERT OR IGNORE INTO clients (id, name, pod, monthly_retainer_usd, retainer_hours_cap, overage_rate_usd, billing_model, start_date, end_date) VALUES (?,?,?,?,?,?,?,?,?)").run(
    "ff_test", "Fixed Test", "Pod A", 15000, 120, 0, "fixed_fee", "2026-11-15", "2027-01-15"
  );
  d.prepare("INSERT OR IGNORE INTO client_mappings (source_system, external_ref, client_id) VALUES ('harvest','proj-ff','ff_test')").run();
  upsertTimeEntries([
    { source_system: "harvest", external_id: "ff1", project_id: "proj-ff", user_id: "Priya Patel (Senior Dev)", hours: 40, billable: true, hourly_cost_usd: 100, logged_at: `${period}-05` },
  ]);
  const aggWithFixed = runAggregation(period);
  const dashWithFixed = getDashboard(period);
  const ffRow = dashWithFixed.clients.find((c: any) => c.id === "ff_test");
  assert.ok(ffRow);
  assert.equal(ffRow.mtd_prorated_margin_pct, null);
  // Portfolio mtd_prorated_margin_pct should remain unchanged from before ff_test was added
  assert.equal(aggWithFixed.portfolio.mtd_prorated_margin_pct, dash.kpis?.net_delivery_margin.mtd_prorated_margin_pct);
});
