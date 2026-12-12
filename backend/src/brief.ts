/**
 * Bounded AI Weekly Brief.
 * The LLM receives ONLY a small pre-aggregated JSON object (no rows, no raw DB data, no PII beyond client name),
 * must answer through a forced tool schema, and every number it writes is verified against the input.
 * Any violation => deterministic template is used instead. The LLM never sends anything: drafts await human approval.
 */
import { db, currentPeriod } from "./db.ts";
import { config } from "./config.ts";
import { log } from "./log.ts";
import type { Portfolio } from "./engine.ts";

export type BriefInput = {
  period_month: string;
  portfolio: Pick<Portfolio, "retainer_revenue_usd" | "net_margin_pct" | "target_margin_pct" | "unbilled_overage_usd"
    | "overage_hours" | "over_scope_count" | "watch_count" | "utilization_pct" | "data_completeness_pct" | "untagged_entries">;
  anomalies: {
    client: string; status: string; billing_model?: string; hours_used: number; hours_cap: number; burn_pct: number;
    projected_burn_pct: number | null; timeline_pct?: number | null; budget_pct?: number | null;
    overage_hours: number; unbilled_overage_usd: number; projected_unbilled_usd: number; net_margin_pct: number;
    out_of_scope_tasks: string[];
  }[];
  open_actions: { kind: string; subject_type: string; subject_id: string; due_date: string | null; status: string }[];
  email_target: { client: string; contact_email: string | null } | null;
};

export type Brief = {
  bullets: string[];
  email: { client_id: string | null; to: string; subject: string; body: string } | null;
  generator: string;
};

export function buildBriefInput(period = currentPeriod()): BriefInput & { _email_client_id: string | null } {
  const d = db();
  const p = JSON.parse((d.prepare("SELECT payload_json FROM portfolio_metrics WHERE period_month = ?").get(period) as any)?.payload_json ?? "null");
  if (!p) throw new Error(`No aggregated metrics for ${period}; run aggregation first`);
  const rows = d.prepare(`
    SELECT m.*, c.name, c.contact_email, c.billing_model FROM client_metrics m JOIN clients c ON c.id = m.client_id
    WHERE m.period_month = ? AND m.status != 'Healthy'
    ORDER BY CASE m.status WHEN 'Over-Scope' THEN 0 ELSE 1 END, m.unbilled_overage_usd DESC, m.burn_pct DESC LIMIT 5`).all(period) as any[];
  const oos = d.prepare("SELECT name FROM tasks WHERE client_id = ? AND in_scope = 0 ORDER BY updated_at DESC LIMIT 3");
  const anomalies = rows.map((r) => ({
    client: r.name, status: r.status, billing_model: r.billing_model, hours_used: r.hours_used, hours_cap: r.hours_cap, burn_pct: r.burn_pct,
    projected_burn_pct: r.projected_burn_pct ?? null, timeline_pct: r.timeline_pct ?? null, budget_pct: r.budget_pct ?? null,
    overage_hours: r.overage_hours, unbilled_overage_usd: r.unbilled_overage_usd,
    projected_unbilled_usd: r.projected_unbilled_usd ?? 0, net_margin_pct: r.net_margin_pct,
    out_of_scope_tasks: (oos.all(r.client_id) as any[]).map((t) => String(t.name).slice(0, 80)),
  }));
  const top = rows[0];
  const openActions = d.prepare("SELECT kind, subject_type, subject_id, due_date, status FROM actions WHERE status != 'done' ORDER BY due_date IS NULL, due_date LIMIT 10").all() as any[];
  return {
    period_month: period,
    portfolio: {
      retainer_revenue_usd: p.retainer_revenue_usd, net_margin_pct: p.net_margin_pct, target_margin_pct: p.target_margin_pct,
      unbilled_overage_usd: p.unbilled_overage_usd, overage_hours: p.overage_hours, over_scope_count: p.over_scope_count,
      watch_count: p.watch_count, utilization_pct: p.utilization_pct, data_completeness_pct: p.data_completeness_pct,
      untagged_entries: p.untagged_entries,
    },
    anomalies,
    open_actions: openActions.map((a) => ({ kind: String(a.kind), subject_type: String(a.subject_type), subject_id: String(a.subject_id), due_date: a.due_date ?? null, status: String(a.status) })),
    email_target: top ? { client: top.name, contact_email: top.contact_email } : null,
    _email_client_id: top?.client_id ?? null,
  };
}

const fmtUsd = (n: number) => "$" + Math.round(n).toLocaleString("en-US");

export function templateBrief(input: BriefInput, clientId: string | null): Brief {
  const bullets = input.anomalies.slice(0, 3).map((a) => {
    if (a.status === "Over-Scope") {
      return a.overage_hours > 0
        ? `${a.client} (+${a.overage_hours} hrs over cap): projected margin at ${a.net_margin_pct}% with ${fmtUsd(a.unbilled_overage_usd)} unbilled overage.`
        : `${a.client} (pacing ${a.projected_burn_pct ?? a.burn_pct}%): projected EOM margin at ${a.net_margin_pct}% with ${fmtUsd(a.projected_unbilled_usd)} projected unbilled overage.`;
    }
    if (a.billing_model === "fixed_fee" && a.budget_pct != null && a.timeline_pct != null) {
      return `${a.client} (${Math.round(a.budget_pct)}% budget vs ${Math.round(a.timeline_pct)}% timeline): ${a.hours_used} of ${a.hours_cap} hrs used; lifetime margin ${a.net_margin_pct}%.`;
    }
    return `${a.client} (Watch at ${a.projected_burn_pct ?? a.burn_pct}%): ${a.hours_used} of ${a.hours_cap} hrs used; projected EOM margin ${a.net_margin_pct}%.`;
  });
  if (bullets.length < 3 && input.portfolio.untagged_entries > 0)
    bullets.push(`Data completeness at ${input.portfolio.data_completeness_pct}%: ${input.portfolio.untagged_entries} untagged time entries need attribution.`);
  if (bullets.length < 3 && input.open_actions.length > 0)
    bullets.push("Open delivery actions remain in the action loop and should be reviewed before month close.");
  if (bullets.length === 0) bullets.push(`All clients healthy; portfolio net margin ${input.portfolio.net_margin_pct}% vs ${input.portfolio.target_margin_pct}% target.`);
  return { bullets, email: templateEmail(input, clientId), generator: "template" };
}

function templateEmail(input: BriefInput, clientId: string | null): Brief["email"] {
  const t = input.email_target; const a = input.anomalies[0];
  if (!t || !a) return null;
  const body = a.status === "Over-Scope"
    ? (a.overage_hours > 0
      ? `Hi team,\n\nQuick scope check on this month's retainer. We've logged ${a.hours_used} hours against the ${a.hours_cap}-hour cap (${a.overage_hours} hours over)${a.out_of_scope_tasks.length ? `, mainly driven by: ${a.out_of_scope_tasks.join("; ")}` : ""}.\n\nCould we find 20 minutes this week to agree on either a change order for the additional work or a re-prioritised backlog for the rest of the cycle?\n\nBest regards,`
      : `Hi team,\n\nQuick scope check on this month's retainer. We've logged ${a.hours_used} hours of the ${a.hours_cap}-hour cap so far and are pacing at ${a.projected_burn_pct ?? a.burn_pct}% for the month${a.out_of_scope_tasks.length ? `, mainly driven by: ${a.out_of_scope_tasks.join("; ")}` : ""}.\n\nCould we find 20 minutes this week to agree on either a change order for the additional work or a re-prioritised backlog for the rest of the cycle?\n\nBest regards,`)
    : `Hi team,\n\nA heads-up before we hit the cap: we're at ${a.burn_pct}% of this month's ${a.hours_cap}-hour retainer (${a.hours_used} hours used, pacing ${a.projected_burn_pct ?? a.burn_pct}%).\n\nCan we align this week on which remaining items are the priority, so we stay within scope or agree any extension in advance?\n\nBest regards,`;
  return { client_id: clientId, to: t.contact_email ?? "", subject: `${t.client} — Monthly Retainer Scope & Sprint Alignment`, body };
}

/*
 * Grounding by construction: the LLM never writes a number. It writes placeholders like
 * {{anomalies.0.unbilled_overage_usd}} or {{portfolio.net_margin_pct}}; the server substitutes the real,
 * formatted value. Any digit, currency sign/word, magnitude word or spelled-out number left in the raw
 * LLM text (outside placeholders) rejects the output, and the deterministic template is used instead.
 */
const PH = /\{\{\s*([a-z_]+(?:\.[a-z0-9_]+)*)\s*\}\}/gi;
const FORBIDDEN = new RegExp([
  "\\d", "[$€£¥₹]", "\\b(usd|eur|gbp|inr|dollars?|bucks|euros?|pounds?|rupees?|cents?)\\b",
  "\\b(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion|trillion|grand|half|double|triple|dozen|couple|several|\\w+fold|percent|pct)\\b",
].join("|"), "i");

/** True if `raw` (LLM text with placeholders) contains no numbers of its own and every placeholder resolves. */
export function numbersAreGrounded(raw: string, input: unknown): boolean {
  let bad = false;
  const stripped = raw.replace(PH, (_, path) => { if (resolvePath(input, path) === undefined) bad = true; return " "; });
  return !bad && !FORBIDDEN.test(stripped);
}

function resolvePath(obj: any, path: string): string | number | undefined {
  let v = obj;
  for (const k of path.split(".")) { if (v == null || typeof v !== "object") return undefined; v = v[k]; }
  return typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" ? v : undefined;
}

function formatValue(key: string, v: string | number): string {
  if (typeof v === "string") return v;
  if (key.endsWith("_usd")) return "$" + Math.round(v).toLocaleString("en-US");
  if (key.endsWith("_pct")) return `${v}%`;
  if (key.includes("hours")) return `${v} hrs`;
  return String(v);
}

/** Substitute placeholders with server-formatted values (only call after numbersAreGrounded passed). */
export function fillPlaceholders(raw: string, input: unknown): string {
  return raw.replace(PH, (_, path) => formatValue(path.split(".").at(-1)!, resolvePath(input, path)!));
}

const TOOL = {
  name: "weekly_brief",
  description: "Return the weekly anomaly brief and a scope-check email draft.",
  input_schema: {
    type: "object",
    properties: {
      bullets: { type: "array", items: { type: "string", maxLength: 400 }, minItems: 1, maxItems: 3,
        description: "Each bullet uses {{path}} placeholders for every figure and name, e.g. {{anomalies.0.client}}." },
      email_body: { type: "string", maxLength: 2000, description: "Uses {{path}} placeholders for every figure; no digits." },
    },
    required: ["bullets", "email_body"],
  },
};

async function callLlm(input: BriefInput): Promise<{ bullets: string[]; email_body: string }> {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    signal: AbortSignal.timeout(60_000),
    headers: { "x-api-key": config.anthropicKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({
      model: config.anthropicModel,
      max_tokens: 1200,
      system: "You write a weekly delivery brief for an agency owner from the JSON metrics provided. You must NEVER write a number, digit, currency or quantity word yourself. Refer to every figure with a placeholder naming its JSON path in double braces, e.g. {{anomalies.0.client}} is {{anomalies.0.overage_hours}} over cap with {{anomalies.0.unbilled_overage_usd}} unbilled; margin {{anomalies.0.net_margin_pct}}. Values are formatted for you (units included), so do not add $, %, or 'hrs'. Write up to 3 concise anomaly bullets, most severe first. Then draft a short, warm, non-accusatory scope-check email body to email_target.client (no subject line, no signature name), again using placeholders only. If email_target is null, return an empty email_body.",
      tools: [TOOL],
      tool_choice: { type: "tool", name: TOOL.name },
      messages: [{ role: "user", content: "Metrics JSON:\n" + JSON.stringify(input) }],
    }),
  });
  if (!res.ok) throw new Error(`LLM HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const j: any = await res.json();
  const out = j.content?.find((b: any) => b.type === "tool_use")?.input;
  if (!out || !Array.isArray(out.bullets)) throw new Error("LLM returned no structured output");
  return out;
}

export async function generateBrief(period = currentPeriod()): Promise<Brief & { id: number }> {
  const { _email_client_id, ...input } = buildBriefInput(period);
  let brief = templateBrief(input, _email_client_id);
  if (config.anthropicKey) {
    try {
      const out = await callLlm(input);
      const raw = out.bullets.slice(0, 3).map((b) => String(b).trim()).filter(Boolean);
      const body = String(out.email_body ?? "").trim();
      const ok = raw.length > 0 && raw.every((b) => numbersAreGrounded(b, input)) && numbersAreGrounded(body, input);
      if (ok) {
        const bullets = raw.map((b) => fillPlaceholders(b, input));
        const email = brief.email && body ? { ...brief.email, body: fillPlaceholders(body, input) } : brief.email;
        brief = { bullets, email, generator: `llm:${config.anthropicModel}` };
      } else log.warn("LLM brief rejected: wrote its own numbers or bad placeholders; using template", { raw });
    } catch (e) { log.error("LLM brief failed; using template", { err: String(e) }); }
  }
  const id = Number(db().prepare("INSERT INTO briefs (period_month, input_json, bullets_json, email_json, generator) VALUES (?,?,?,?,?)")
    .run(period, JSON.stringify(input), JSON.stringify(brief.bullets), JSON.stringify(brief.email), brief.generator).lastInsertRowid);
  return { id, ...brief };
}

export function latestBrief(period = currentPeriod()) {
  const r = db().prepare("SELECT * FROM briefs WHERE period_month = ? ORDER BY id DESC LIMIT 1").get(period) as any;
  if (!r) return null;
  return { id: r.id, bullets: JSON.parse(r.bullets_json), email: JSON.parse(r.email_json), generator: r.generator, created_at: r.created_at };
}
