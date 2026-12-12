import { createHash, randomUUID } from "node:crypto";
import { db } from "./db.ts";

export function headerSignature(headers: string[]): string {
  return createHash("sha256").update(headers.map((h) => h.trim().toLowerCase()).join("\0"), "utf8").digest("hex");
}

/** A named source gets one approved header shape. Unnamed ad-hoc uploads remain mappable by design. */
export function matchSourceProfile(name: string | null, kind: "time" | "revenue" | "tasks" | "deliverables", headers: string[]) {
  if (!name) return { profile: null, structuralDrift: false, signature: headerSignature(headers) };
  const signature = headerSignature(headers);
  const profile = db().prepare("SELECT * FROM source_profiles WHERE name = ? AND kind = ? ORDER BY version DESC LIMIT 1").get(name, kind) as any;
  if (!profile) {
    const id = randomUUID();
    db().prepare(`INSERT INTO source_profiles (id, name, kind, header_signature, cadence_label) VALUES (?, ?, ?, ?, ?)`)
      .run(id, name, kind, signature, null);
    return { profile: db().prepare("SELECT * FROM source_profiles WHERE id = ?").get(id), structuralDrift: false, signature };
  }
  return { profile, structuralDrift: profile.header_signature !== signature, signature };
}

export function markSourceReceived(id: string | null | undefined) {
  if (id) db().prepare("UPDATE source_profiles SET last_received_at = datetime('now') WHERE id = ?").run(id);
}
