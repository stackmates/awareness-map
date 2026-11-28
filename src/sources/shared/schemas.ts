/** Zod building blocks for prepared rows. Strict objects: an unexpected field fails validation. */
import { z } from "zod";

export const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const utcTimestamp = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
export const cents = z.number().int().nonnegative();
export const count = z.number().int().nonnegative();
export const text = z.string().min(1);

export const spendRow = (platform: "meta" | "google") =>
  z.strictObject({
    campaign_key: z.string().regex(new RegExp(`^${platform}:\\d+$`)),
    platform: z.literal(platform),
    campaign_name: text,
    client_name: text,
    day: isoDay,
    amount_cents: cents,
    impressions: count,
    clicks: count,
    conversions: z.number().nonnegative(),
  });
