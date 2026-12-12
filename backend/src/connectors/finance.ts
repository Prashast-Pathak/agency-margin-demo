import { config } from "../config.ts";
import type { Connector } from "./types.ts";
import type { InvoiceCostIn } from "../ingest.ts";
import { getJson, tokenRequest, pageGuard } from "./http.ts";

const env = config.env;
const month = (d: string) => String(d).slice(0, 7);

export const quickbooks: Connector = {
  provider: "quickbooks", label: "QuickBooks Online", category: "finance", usesOAuth: true,
  isConfigured: () => !!(env("QUICKBOOKS_CLIENT_ID") && env("QUICKBOOKS_CLIENT_SECRET") && env("QUICKBOOKS_REALM_ID")),
  authorizeUrl: (state, redirect_uri) => `https://appcenter.intuit.com/connect/oauth2?${new URLSearchParams({
    client_id: env("QUICKBOOKS_CLIENT_ID"), response_type: "code", scope: "com.intuit.quickbooks.accounting", redirect_uri, state })}`,
  exchangeCode: (code, redirect_uri) => tokenRequest("quickbooks", "https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer",
    { grant_type: "authorization_code", code, redirect_uri },
    { basicAuth: [env("QUICKBOOKS_CLIENT_ID"), env("QUICKBOOKS_CLIENT_SECRET")] }),
  refresh: (refresh_token) => tokenRequest("quickbooks", "https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer",
    { grant_type: "refresh_token", refresh_token },
    { basicAuth: [env("QUICKBOOKS_CLIENT_ID"), env("QUICKBOOKS_CLIENT_SECRET")] }),
  async fetchSince(token, since) {
    const h = { authorization: `Bearer ${token}` };
    const base = `https://quickbooks.api.intuit.com/v3/company/${env("QUICKBOOKS_REALM_ID")}/query?minorversion=73&query=`;
    const q = async (entity: string) => {
      const rows: any[] = [];
      const more = pageGuard(200);
      for (let start = 1; more(start); start += 1000) {
        const sql = `select * from ${entity} where MetaData.LastUpdatedTime >= '${since}' startposition ${start} maxresults 1000`;
        const r: any = await getJson(base + encodeURIComponent(sql), h);
        const batch = r.QueryResponse?.[entity] ?? [];
        rows.push(...batch);
        if (batch.length < 1000) return rows;
      }
      return rows;
    };
    const out: InvoiceCostIn[] = [];
    for (const inv of await q("Invoice")) {
      out.push({ source_system: "quickbooks", external_id: `inv:${inv.Id}`, external_client_ref: `customer:${inv.CustomerRef?.value}`,
        revenue_usd: Number(inv.TotalAmt) - Number(inv.TxnTaxDetail?.TotalTax ?? 0), // voided invoices have TotalAmt 0
        contractor_cost_usd: 0, period_month: month(inv.TxnDate) });
    }
    // Contractor costs: bill lines marked billable to a customer.
    for (const bill of await q("Bill")) {
      for (const line of bill.Line ?? []) {
        const det = line.AccountBasedExpenseLineDetail ?? line.ItemBasedExpenseLineDetail;
        if (!det?.CustomerRef?.value) continue;
        out.push({ source_system: "quickbooks", external_id: `bill:${bill.Id}:${line.Id}`, external_client_ref: `customer:${det.CustomerRef.value}`,
          revenue_usd: 0, contractor_cost_usd: Number(line.Amount) || 0, period_month: month(bill.TxnDate) });
      }
    }
    // Deletions are invisible to `query`; the CDC endpoint (<= 30 days) reports them.
    const cdcSince = new Date(Math.max(new Date(since).getTime(), Date.now() - 29 * 864e5)).toISOString();
    const cdc: any = await getJson(`https://quickbooks.api.intuit.com/v3/company/${env("QUICKBOOKS_REALM_ID")}/cdc?entities=Invoice,Bill&changedSince=${encodeURIComponent(cdcSince)}&minorversion=73`, h);
    const deleted: string[] = [];
    for (const resp of cdc.CDCResponse?.[0]?.QueryResponse ?? []) {
      for (const x of resp.Invoice ?? []) if (x.status === "Deleted") deleted.push(`inv:${x.Id}`);
      for (const x of resp.Bill ?? []) if (x.status === "Deleted") deleted.push(`bill:${x.Id}`);
    }
    return { invoices: out, deleted_invoice_prefixes: deleted };
  },
};

export const xero: Connector = {
  provider: "xero", label: "Xero", category: "finance", usesOAuth: true,
  isConfigured: () => !!(env("XERO_CLIENT_ID") && env("XERO_CLIENT_SECRET") && env("XERO_TENANT_ID")),
  authorizeUrl: (state, redirect_uri) => `https://login.xero.com/identity/connect/authorize?${new URLSearchParams({
    response_type: "code", client_id: env("XERO_CLIENT_ID"), redirect_uri, scope: "offline_access accounting.transactions.read", state })}`,
  exchangeCode: (code, redirect_uri) => tokenRequest("xero", "https://identity.xero.com/connect/token",
    { grant_type: "authorization_code", code, redirect_uri }, { basicAuth: [env("XERO_CLIENT_ID"), env("XERO_CLIENT_SECRET")] }),
  refresh: (refresh_token) => tokenRequest("xero", "https://identity.xero.com/connect/token",
    { grant_type: "refresh_token", refresh_token }, { basicAuth: [env("XERO_CLIENT_ID"), env("XERO_CLIENT_SECRET")] }),
  async fetchSince(token, since) {
    const h = { authorization: `Bearer ${token}`, "xero-tenant-id": env("XERO_TENANT_ID"), "If-Modified-Since": new Date(since).toUTCString() };
    const out: InvoiceCostIn[] = [];
    const more = pageGuard();
    for (let page = 1; more(page); page++) {
      const r: any = await getJson(`https://api.xero.com/api.xro/2.0/Invoices?page=${page}`, h);
      const batch = r.Invoices ?? [];
      for (const inv of batch) {
        const voided = inv.Status === "VOIDED" || inv.Status === "DELETED";
        const amt = voided ? 0 : Number(inv.SubTotal) || 0;
        const d = inv.DateString ?? new Date(Number(String(inv.Date).match(/\d+/)?.[0])).toISOString();
        out.push({ source_system: "xero", external_id: inv.InvoiceID, external_client_ref: `contact:${inv.Contact?.ContactID}`,
          revenue_usd: inv.Type === "ACCREC" ? amt : 0, contractor_cost_usd: inv.Type === "ACCPAY" ? amt : 0, period_month: month(d) });
      }
      if (batch.length < 100) break;
    }
    return { invoices: out };
  },
};
