import Router from "koa-router";
import { Context } from "koa";
import { logger } from "../utils/logger";
import { requireAuth, getShopDomain } from "../middleware/shopify-session";
import {
  MerchantApiService,
  ShopNotFoundError,
  AlertNotFoundError,
  MerchantApiValidationError,
  AlertStatus,
} from "../services/merchant-api-service";
import {
  TestAlertService,
  TestAlertChannel,
  TestAlertDelayType,
  NotificationDispatchError,
} from "../services/test-alert-service";
import { EmailService } from "../services/email-service";
import { SMSService } from "../services/sms-service";
import { billingService } from "../services/billing-service";

// No router-level prefix (LAUNCH_PLAN A3): server.ts mounts this router
// at /api. A prefix here double-prefixed every route to /api/api/*.
const router = new Router();
const merchantApi = new MerchantApiService();

/**
 * Plan gate (LAUNCH_PLAN WS-F F1): SMS is a paid feature (Pro+). Resolves
 * the shop's App Pricing tier and, when SMS is not allowed, writes the 403
 * response and returns false. BillingService fails closed to "free" on any
 * lookup error, so a Shopify outage can never unlock a paid feature.
 */
async function ensureSmsPlan(
  ctx: Context,
  shopDomain: string,
): Promise<boolean> {
  const plan = await billingService.getCurrentPlan(shopDomain);
  if (billingService.isSmsAllowed(plan)) {
    return true;
  }
  ctx.status = 403;
  ctx.body = {
    error: "SMS notifications require the Pro plan or above",
    code: "PLAN_UPGRADE_REQUIRED",
  };
  return false;
}

// Lazy singleton — env vars must be present at call time (Vercel cold
// start has them; tests mock the underlying services). Constructed once
// per process so SendGrid/Twilio clients aren't re-instantiated per
// request.
let testAlertServiceInstance: TestAlertService | undefined;
function getTestAlertService(): TestAlertService {
  if (!testAlertServiceInstance) {
    const sgKey = process.env.SENDGRID_API_KEY ?? "";
    const twSid = process.env.TWILIO_ACCOUNT_SID ?? "";
    const twToken = process.env.TWILIO_AUTH_TOKEN ?? "";
    const twPhone = process.env.TWILIO_PHONE_NUMBER ?? "";
    testAlertServiceInstance = new TestAlertService(
      new EmailService(sgKey),
      new SMSService(twSid, twToken, twPhone),
    );
  }
  return testAlertServiceInstance;
}

/**
 * Map a service-layer error onto the appropriate HTTP response.
 * - ShopNotFoundError       → 404
 * - MerchantApiValidationError → 400 with the original code
 * - everything else         → 500 (caller logs at the route)
 */
function respondWithServiceError(
  ctx: Context,
  error: unknown,
  fallbackMessage: string,
): void {
  if (error instanceof ShopNotFoundError) {
    logger.warn("Shop not found in database", { shop: error.shopDomain });
    ctx.status = 404;
    ctx.body = { error: "Shop not found" };
    return;
  }
  if (error instanceof AlertNotFoundError) {
    ctx.status = 404;
    ctx.body = { error: "Alert not found" };
    return;
  }
  // A provider refusal is the merchant's problem to act on (out of credit,
  // unverified sender), so it is reported rather than flattened into the
  // generic 500 below. The message is sanitised at the throw site (§6 R16).
  if (error instanceof NotificationDispatchError) {
    ctx.status = 502;
    ctx.body = { error: error.message, code: "NOTIFICATION_DISPATCH_FAILED" };
    return;
  }

  if (error instanceof MerchantApiValidationError) {
    ctx.status = 400;
    ctx.body = { error: error.message, code: error.code };
    return;
  }
  logger.error(
    fallbackMessage,
    error instanceof Error ? error : new Error(String(error)),
    { shop: ctx.state.shop },
  );
  ctx.status = 500;
  ctx.body = { error: fallbackMessage };
}

/**
 * GET /api/alerts
 * Get all delay alerts for authenticated shop
 */
router.get("/alerts", requireAuth, async(ctx: Context) => {
  try {
    const shopDomain = getShopDomain(ctx);
    const alerts = await merchantApi.getAlerts(shopDomain);
    ctx.status = 200;
    ctx.body = { success: true, data: alerts, count: alerts.length };
  } catch (error) {
    respondWithServiceError(ctx, error, "Failed to fetch alerts");
  }
});

/**
 * PUT /api/alerts/:id/status
 * Persist the merchant's triage status for one alert
 * (active | resolved | dismissed). Multi-tenant safe via the service.
 */
router.put("/alerts/:id/status", requireAuth, async(ctx: Context) => {
  try {
    const shopDomain = getShopDomain(ctx);
    const alertId = ctx.params.id;
    const body = ctx.request.body as { status?: string };
    await merchantApi.updateAlertStatus(
      shopDomain,
      alertId,
      body.status as AlertStatus,
    );
    ctx.status = 200;
    ctx.body = { success: true };
  } catch (error) {
    respondWithServiceError(ctx, error, "Failed to update alert status");
  }
});

/**
 * GET /api/orders
 * Get recent orders for authenticated shop
 * @query limit - Number of orders to return (default: 50, max: 200)
 */
router.get("/orders", requireAuth, async(ctx: Context) => {
  try {
    const shopDomain = getShopDomain(ctx);
    const limit = Math.min(parseInt(ctx.query.limit as string) || 50, 200);
    const orders = await merchantApi.getOrders(shopDomain, limit);
    ctx.status = 200;
    ctx.body = { success: true, data: orders, count: orders.length };
  } catch (error) {
    respondWithServiceError(ctx, error, "Failed to fetch orders");
  }
});

/**
 * GET /api/orders/:id/tracking
 * One order's carrier tracking and events, for the Orders screen (v1.104).
 * 404 when the order does not exist or belongs to another shop.
 */
router.get("/orders/:id/tracking", requireAuth, async(ctx: Context) => {
  const orderId = ctx.params.id;
  if (!/^\d+$/.test(orderId)) {
    ctx.status = 400;
    ctx.body = { success: false, error: "Order id must be a number" };
    return;
  }
  try {
    const tracking = await merchantApi.getOrderTracking(getShopDomain(ctx), orderId);
    if (!tracking) {
      ctx.status = 404;
      ctx.body = { success: false, error: "Order not found" };
      return;
    }
    ctx.status = 200;
    ctx.body = { success: true, data: tracking };
  } catch (error) {
    respondWithServiceError(ctx, error, "Failed to fetch order tracking");
  }
});

/**
 * GET /api/settings
 * Get app settings for authenticated shop (seeds defaults on first read)
 */
router.get("/settings", requireAuth, async(ctx: Context) => {
  try {
    const shopDomain = getShopDomain(ctx);
    const settings = await merchantApi.getSettings(shopDomain);
    ctx.status = 200;
    ctx.body = { success: true, data: settings };
  } catch (error) {
    respondWithServiceError(ctx, error, "Failed to fetch settings");
  }
});

/**
 * PUT /api/settings
 * Update app settings for authenticated shop (partial updates supported)
 */
router.put("/settings", requireAuth, async(ctx: Context) => {
  try {
    const shopDomain = getShopDomain(ctx);
    const body = ctx.request.body as Record<string, unknown>;
    // Enabling SMS is gated on plan >= Pro (disabling is always allowed).
    if (body.sms_enabled === true && !(await ensureSmsPlan(ctx, shopDomain))) {
      return;
    }
    await merchantApi.updateSettings(shopDomain, {
      delay_threshold_days: body.delay_threshold_days as number | undefined,
      email_enabled: body.email_enabled as boolean | undefined,
      sms_enabled: body.sms_enabled as boolean | undefined,
      notification_template: body.notification_template as string | undefined,
      custom_message: body.custom_message as string | null | undefined,
    });
    ctx.status = 200;
    ctx.body = { success: true, message: "Settings updated successfully" };
  } catch (error) {
    respondWithServiceError(ctx, error, "Failed to update settings");
  }
});

/**
 * GET /api/analytics
 * Get analytics and statistics for authenticated shop
 */
router.get("/analytics", requireAuth, async(ctx: Context) => {
  try {
    const shopDomain = getShopDomain(ctx);
    const data = await merchantApi.getAnalytics(shopDomain);
    ctx.status = 200;
    ctx.body = { success: true, data };
  } catch (error) {
    respondWithServiceError(ctx, error, "Failed to fetch analytics");
  }
});

/**
 * GET /api/shop
 * Get current shop information
 */
router.get("/shop", requireAuth, async(ctx: Context) => {
  try {
    const shopDomain = getShopDomain(ctx);
    const shop = await merchantApi.getShop(shopDomain);
    ctx.status = 200;
    ctx.body = { success: true, data: shop };
  } catch (error) {
    respondWithServiceError(ctx, error, "Failed to fetch shop");
  }
});

/**
 * GET /api/merchant-settings
 * Get merchant contact information and delay type toggles (Phase 2.6)
 */
router.get("/merchant-settings", requireAuth, async(ctx: Context) => {
  try {
    const shopDomain = getShopDomain(ctx);
    const data = await merchantApi.getMerchantSettings(shopDomain);
    ctx.status = 200;
    ctx.body = { success: true, data };
  } catch (error) {
    respondWithServiceError(ctx, error, "Failed to fetch merchant settings");
  }
});

/**
 * PUT /api/merchant-settings
 * Update merchant contact information and/or delay type toggles (Phase 2.6)
 */
router.put("/merchant-settings", requireAuth, async(ctx: Context) => {
  try {
    const shopDomain = getShopDomain(ctx);
    const body = ctx.request.body as Record<string, unknown>;
    await merchantApi.updateMerchantSettings(shopDomain, {
      merchantEmail: body.merchantEmail as string | null | undefined,
      merchantPhone: body.merchantPhone as string | null | undefined,
      merchantName: body.merchantName as string | null | undefined,
      warehouseDelaysEnabled: body.warehouseDelaysEnabled as boolean | undefined,
      carrierDelaysEnabled: body.carrierDelaysEnabled as boolean | undefined,
      transitDelaysEnabled: body.transitDelaysEnabled as boolean | undefined,
    });
    ctx.status = 200;
    ctx.body = {
      success: true,
      message: "Merchant settings updated successfully",
    };
  } catch (error) {
    respondWithServiceError(ctx, error, "Failed to update merchant settings");
  }
});

/**
 * POST /api/test-alert
 * Dispatch a sample delay alert to the merchant's configured contact
 * (or per-request override) so the merchant can verify their
 * SendGrid/Twilio routing + template rendering without waiting for a
 * real delay (Phase 2.1.e). Dry-run with respect to the alert pipeline:
 * no delay_alerts row inserted, no BullMQ enqueue.
 *
 * Body: { delayType: 'warehouse'|'carrier'|'transit',
 *         channels?: ('email'|'sms')[],
 *         recipientEmail?: string|null,
 *         recipientPhone?: string|null }
 */
router.post("/test-alert", requireAuth, async(ctx: Context) => {
  try {
    const shopDomain = getShopDomain(ctx);
    const body = ctx.request.body as Record<string, unknown>;
    const requestedChannels = body.channels as TestAlertChannel[] | undefined;
    // Requesting the SMS channel is gated on plan >= Pro. Default-channel
    // dispatch is governed by app_settings.sms_enabled, which the
    // PUT /settings gate already prevents free-tier shops from enabling.
    if (
      requestedChannels?.includes("sms") &&
      !(await ensureSmsPlan(ctx, shopDomain))
    ) {
      return;
    }
    const result = await getTestAlertService().dispatchTestAlert(shopDomain, {
      delayType: body.delayType as TestAlertDelayType,
      channels: requestedChannels,
      recipientEmail: body.recipientEmail as string | null | undefined,
      recipientPhone: body.recipientPhone as string | null | undefined,
    });
    ctx.status = 200;
    ctx.body = { success: true, data: result };
  } catch (error) {
    respondWithServiceError(ctx, error, "Failed to dispatch test alert");
  }
});

/**
 * GET /api/plan
 * Resolve the shop's current Shopify App Pricing tier (LAUNCH_PLAN WS-F F1).
 * BillingService reads currentAppInstallation.activeSubscriptions from the
 * Admin GraphQL API and FAILS CLOSED to "free" on any lookup error, so this
 * endpoint always returns a usable tier for feature gating.
 */
router.get("/plan", requireAuth, async(ctx: Context) => {
  try {
    const shopDomain = getShopDomain(ctx);
    const plan = await billingService.getCurrentPlan(shopDomain);
    ctx.status = 200;
    ctx.body = {
      success: true,
      data: {
        plan,
        smsAllowed: billingService.isSmsAllowed(plan),
        planConfig: billingService.getPlanConfig(plan),
      },
    };
  } catch (error) {
    respondWithServiceError(ctx, error, "Failed to resolve plan");
  }
});

/**
 * Health check endpoint for API routes
 * Does not require authentication
 */
router.get("/health", async(ctx: Context) => {
  ctx.status = 200;
  ctx.body = {
    status: "ok",
    timestamp: new Date().toISOString(),
    service: "api",
  };
});

export { router as apiRoutes };
