/**
 * Carrier tracking is the Pro feature: it is the one that costs us money per
 * parcel (EasyPost), so free shops never create that spend. A trialing Pro
 * subscription counts, since Shopify reports it as ACTIVE. The answer is
 * cached per shop for ten minutes so a sweep does not ask Shopify once per
 * parcel; getCurrentPlan already fails closed to "free".
 */
import { billingService } from "./billing-service";

const CACHE_TTL_MS = 10 * 60 * 1000;
const cache = new Map<string, { allowed: boolean; checkedAtMs: number }>();

export function resetCarrierAccessCache(): void {
  cache.clear();
}

export async function carrierTrackingAllowed(
  shopDomain: string,
  nowMs: number = Date.now(),
): Promise<boolean> {
  if (!shopDomain) {
    return false;
  }
  const cached = cache.get(shopDomain);
  if (cached && nowMs - cached.checkedAtMs < CACHE_TTL_MS) {
    return cached.allowed;
  }
  const plan = await billingService.getCurrentPlan(shopDomain);
  const allowed = plan !== "free";
  cache.set(shopDomain, { allowed, checkedAtMs: nowMs });
  return allowed;
}
