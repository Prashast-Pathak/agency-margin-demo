import type { TimeEntryIn, InvoiceCostIn, TaskIn } from "../ingest.ts";
import type { TokenSet } from "./http.ts";

export type Category = "time" | "tasks" | "finance";

export type FetchResult = {
  time?: TimeEntryIn[]; tasks?: TaskIn[]; invoices?: InvoiceCostIn[];
  /** When set, `time` is the COMPLETE set of entries logged on/after this date: anything else is tombstoned. */
  complete_time_from?: string;
  /** external_id (or "<id>:" line prefix) of invoice/bill rows deleted upstream. */
  deleted_invoice_prefixes?: string[];
};

export interface Connector {
  provider: string;
  label: string;
  category: Category;
  usesOAuth: boolean;
  isConfigured(): boolean;
  authorizeUrl(state: string, redirectUri: string): string;
  exchangeCode(code: string, redirectUri: string): Promise<TokenSet>;
  refresh(refreshToken: string): Promise<TokenSet>;
  /** Pull everything updated since `since` (ISO). Must be safe to re-run (idempotent upserts downstream). */
  fetchSince(accessToken: string, since: string): Promise<FetchResult>;
  /** Optional: complete pull of a logged-date window, used by nightly reconcile to detect upstream deletes. */
  fetchWindow?(accessToken: string, fromDate: string): Promise<FetchResult>;
}
