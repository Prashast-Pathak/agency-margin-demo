import { db } from "./db.ts";

export function listDataSources() {
  return (db().prepare(`SELECT id, name, kind, header_signature, version, cadence_weekday, cadence_label, last_received_at,
    CASE WHEN last_received_at IS NULL THEN 'not_received' ELSE 'received' END AS health
    FROM source_profiles ORDER BY kind, name`).all() as any[]).map((source) => {
    const age = source.last_received_at ? Date.now() - new Date(`${source.last_received_at}Z`).getTime() : null;
    const late = source.cadence_weekday !== null && age !== null && age > 8 * 864e5;
    return { ...source, health: late ? "late" : source.health, expected_message: late ? `${source.name} report is late; previous approved data remains live.` : null };
  });
}

export function updateDataSource(id: string, input: Record<string, unknown>) {
  const cadence = input.cadence_label == null ? null : String(input.cadence_label).trim().slice(0, 120) || null;
  const weekday = input.cadence_weekday == null ? null : Number(input.cadence_weekday);
  if (weekday !== null && (!Number.isInteger(weekday) || weekday < 0 || weekday > 6)) throw new Error("cadence_weekday must be 0-6");
  const result = db().prepare("UPDATE source_profiles SET cadence_label = ?, cadence_weekday = ? WHERE id = ?").run(cadence, weekday, id);
  if (!result.changes) throw new Error("Data source not found");
  return db().prepare("SELECT * FROM source_profiles WHERE id = ?").get(id);
}
