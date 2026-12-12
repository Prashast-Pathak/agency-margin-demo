import type { Connector } from "./types.ts";
import { harvest, toggl } from "./time.ts";
import { clickup, asana } from "./tasks.ts";
import { quickbooks, xero } from "./finance.ts";

export const CONNECTORS: Record<string, Connector> = { harvest, toggl, clickup, asana, quickbooks, xero };
export const getConnector = (p: string): Connector | undefined => CONNECTORS[p];
