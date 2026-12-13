/**
 * Daily cap on new EasyPost trackers.
 *
 * EasyPost bills each unique tracker ($0.02, $0.03 for USPS) and the wallet
 * auto-refills, so nothing but this cap bounds tracking spend. A repeat create
 * for the same code and carrier within three months returns the original
 * tracker without a new charge, so a code we paid for in the last 85 days is
 * always allowed; only new codes count against the cap. Past the cap, callers
 * fall back to Shopify's own shipment_status, which needs no carrier.
 *
 * Two concurrent claims can each see "under the cap" and overshoot by one or
 * two trackers. That costs cents and is accepted over a lock.
 */
import { query } from "../database/connection";

export const DAILY_NEW_TRACKER_CAP = 50;
/** Pro includes this many new tracked parcels per shop per calendar month (UTC). */
export const PRO_MONTHLY_PARCEL_CAP = 500;
/** Under EasyPost's three-month dedupe window, with margin. */
const PAID_RECENTLY_DAYS = 85;
const DAY_MS = 24 * 60 * 60 * 1000;

export async function claimTracker(
  trackingNumber: string,
  carrierCode: string,
  opts: { cap?: number; now?: Date; shopDomain?: string; perShopMonthlyCap?: number } = {},
): Promise<boolean> {
  const cap = opts.cap ?? DAILY_NEW_TRACKER_CAP;
  const perShopMonthlyCap = opts.perShopMonthlyCap ?? PRO_MONTHLY_PARCEL_CAP;
  const now = opts.now ?? new Date();
  const paidSince = new Date(now.getTime() - PAID_RECENTLY_DAYS * DAY_MS);
  const startOfDay = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );

  const paid = await query<{ found: number }>(
    `SELECT 1 AS found FROM easypost_trackers
     WHERE tracking_number = $1 AND carrier_code = $2 AND created_at >= $3`,
    [trackingNumber, carrierCode, paidSince],
  );
  if (paid.length > 0) {
    return true;
  }

  const today = await query<{ n: string | number }>(
    `SELECT COUNT(*) AS n FROM easypost_trackers WHERE created_at >= $1`,
    [startOfDay],
  );
  if (Number(today[0]?.n ?? 0) >= cap) {
    return false;
  }

  if (opts.shopDomain) {
    const startOfMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const thisMonth = await query<{ n: string | number }>(
      `SELECT COUNT(*) AS n FROM easypost_trackers
       WHERE shop_domain = $1 AND created_at >= $2`,
      [opts.shopDomain, startOfMonth],
    );
    if (Number(thisMonth[0]?.n ?? 0) >= perShopMonthlyCap) {
      return false;
    }
  }

  await query(
    `INSERT INTO easypost_trackers (tracking_number, carrier_code, created_at, shop_domain)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (tracking_number, carrier_code)
     DO UPDATE SET created_at = EXCLUDED.created_at, shop_domain = EXCLUDED.shop_domain`,
    [trackingNumber, carrierCode, now, opts.shopDomain ?? null],
  );
  return true;
}
