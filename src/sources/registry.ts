import { adapter as activityLog } from "./activity-log-csv/adapter.js";
import { adapter as generic } from "./generic/adapter.js";
import { adapter as googleAds } from "./google-ads-csv/adapter.js";
import { adapter as ledger } from "./ledger-csv/adapter.js";
import { adapter as mediaPlan } from "./media-plan-xlsx/adapter.js";
import { adapter as metaAds } from "./meta-ads-csv/adapter.js";
import type { SourceAdapter } from "./types.js";

export const GENERIC = "generic";

export const ADAPTERS: ReadonlyMap<string, SourceAdapter<any>> = new Map(
  [metaAds, googleAds, mediaPlan, ledger, activityLog, generic].map((a) => [a.id, a as SourceAdapter<any>]),
);

export function adapterFor(id: string): SourceAdapter<any> | undefined {
  return ADAPTERS.get(id);
}
