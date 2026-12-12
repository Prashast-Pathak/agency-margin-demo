import { test } from "node:test";
import assert from "node:assert/strict";
import { openDb, setDb } from "../src/db.ts";
import { runAggregation } from "../src/engine.ts";
import { getDashboard } from "../src/dashboard.ts";

test("team breakdown includes rate-only staff and actual calendar-week logged hours", () => {
  const db = openDb(":memory:");
  setDb(db);
  db.exec(`INSERT INTO user_cost_rates (source_system, user_id, hourly_cost_usd, hourly_cost_cents) VALUES ('csv','Rae (Designer)',50,5000), ('harvest','Rae (Designer)',50,5000);
    INSERT INTO time_entries (user_id, hours, billable, source_system, external_id, logged_at, deleted) VALUES
    ('Kai', 9, 1, 'csv', '1', '2025-07-31', 0),
    ('Kai', 2, 1, 'csv', '2', '2025-08-01', 0),
    ('Kai', 3, 0, 'csv', '3', '2025-08-03', 0),
    ('Kai', 4, 1, 'csv', '4', '2025-08-04', 0),
    ('Kai', 8, 1, 'csv', '5', '2025-08-05', 1);`);
  runAggregation('2025-08');
  const { team_utilization, net_delivery_margin } = getDashboard('2025-08').kpis!;
  const breakdown = team_utilization.calc_breakdown;
  assert.equal(breakdown.roster_complete, false);
  assert.equal(breakdown.by_person.length, 2);
  const [kai, rae] = breakdown.by_person;
  assert.equal(kai.hours, 9);
  assert.equal(kai.billable_hours, 6);
  assert.deepEqual(kai.weekly_hours, [{ week_start: '2025-07-28', hours: 5 }, { week_start: '2025-08-04', hours: 4 }]);
  assert.equal(rae.user_name, 'Rae');
  assert.equal(rae.hours, 0);
  assert.deepEqual(rae.weekly_hours, []);
  assert.equal(net_delivery_margin.calc_breakdown.by_person.length, 1);
});
