/**
 * Billing Routes — Shopify App Pricing (LAUNCH_PLAN WS-F F1)
 *
 * Plans are configured in the Partner Dashboard (App Pricing / Managed
 * Pricing); Shopify hosts the plan-selection page and the entire charge
 * lifecycle, so this router intentionally contains no charge-creation,
 * callback, or cancellation code. The shop's live tier is exposed at
 * GET /api/plan (see routes/api.ts).
 *
 * The router is prefix-free — src/server.ts mounts it at /billing.
 */

import Router from "koa-router";
import { logger } from "../utils/logger";
import { billingService } from "../services/billing-service";
import type { Context } from "koa";

const router = new Router();

/**
 * GET /billing/plans
 * Public plan catalog (matches the Partner Dashboard App Pricing plans).
 *
 * Free + Pro since v1.97 (Pro $19/mo, 30-day trial: carrier tracking). Between
 * v1.80 and v1.97 the app was free-only, after the original Pro ($7) and
 * Enterprise ($25) plans were deleted from Shopify App Pricing. This endpoint is unauthenticated, so anyone — a reviewer included —
 * could read it, and advertising a tier Shopify has no record of is grounds
 * for rejection. The tier ladder itself stays in billing-service.ts: SMS is
 * still gated on Pro+ in code, which is the money-path guard, and this route
 * is only about what the app SELLS.
 */
router.get("/plans", async(ctx: Context) => {
  try {
    const plans = {
      free: billingService.getPlanConfig("free"),
      pro: billingService.getPlanConfig("pro"),
    };

    ctx.status = 200;
    ctx.body = {
      success: true,
      plans,
    };
  } catch (error) {
    logger.error("Error fetching billing plans", error as Error);
    ctx.status = 500;
    ctx.body = { error: "Failed to fetch billing plans" };
  }
});

export { router as billingRoutes };
