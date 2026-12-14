/**
 * Queue-sweep cron endpoints — LAUNCH_PLAN B1 (decision D4).
 *
 * Serverless background processing: Vercel Cron invokes these endpoints
 * (GET, with `Authorization: Bearer ${CRON_SECRET}`); each runs one
 * bounded sweep well inside the 30s function cap:
 *
 *   GET|POST /api/cron/delay-check            → DB-driven delay-check sweep
 *   GET|POST /api/cron/notification-dispatch  → DB-driven pending-alert dispatch
 *   GET|POST /api/cron/customer-sync          → drains queued customer-sync jobs
 *   GET|POST /api/cron/token-keepalive        → migrates legacy tokens, rotates refresh tokens
 *   GET|POST /api/cron/sweep-watchdog         → emails support when a sweep has stalled
 *
 * (tracking-refresh lives in tracking-refresh-cron.ts.) Routers carry no
 * prefix (A3): server.ts mounts this at /api/cron. POST is kept for
 * manual/external triggers.
 */
import Router from "koa-router";
import { Context } from "koa";
import { logger } from "../utils/logger";
import { requireCronSecret } from "../middleware/cron-auth";
import { processDelayCheckSweep } from "../queue/sweeps/delay-check-sweep";
import { processNotificationSweep } from "../queue/sweeps/notification-sweep";
import { processCustomerSyncDrain } from "../queue/sweeps/customer-sync-drain";
import { processTokenKeepAliveSweep } from "../queue/sweeps/token-keepalive-sweep";
import {
  processSweepWatchdog,
  recordSweepSuccess,
} from "../services/sweep-watchdog";
import { EmailService } from "../services/email-service";
import { pingHealthcheck } from "../services/healthcheck-ping";
import { SUPPORT_EMAIL } from "../config/support";

const router = new Router();

/**
 * Record a sweep's success for the watchdog. Best-effort: a failed write
 * never fails the sweep that just did its work.
 */
export async function recordHeartbeat(name: string): Promise<void> {
  try {
    await recordSweepSuccess(name);
  } catch (error) {
    logger.warn(`Could not record ${name} heartbeat`, { error: (error as Error).message });
  }
}

function sweepHandler(
  name: string,
  sweep: () => Promise<unknown>,
  heartbeat?: string,
): (ctx: Context) => Promise<void> {
  return async(ctx: Context): Promise<void> => {
    try {
      logger.info(`🕐 ${name} cron started`);
      const stats = await sweep();
      logger.info(`✅ ${name} cron completed`, { stats });
      if (heartbeat) {
        await recordHeartbeat(heartbeat);
      }

      ctx.status = 200;
      ctx.body = {
        success: true,
        stats,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      logger.error(`Error in ${name} cron`, error as Error);
      ctx.status = 500;
      ctx.body = {
        success: false,
        error: (error as Error).message,
        timestamp: new Date().toISOString(),
      };
    }
  };
}

const delayCheckHandler = sweepHandler(
  "delay-check sweep",
  processDelayCheckSweep,
  "delay-check",
);
router.get("/delay-check", requireCronSecret, delayCheckHandler);
router.post("/delay-check", requireCronSecret, delayCheckHandler);

const notificationHandler = sweepHandler(
  "notification-dispatch sweep",
  processNotificationSweep,
  "notification-dispatch",
);
router.get("/notification-dispatch", requireCronSecret, notificationHandler);
router.post("/notification-dispatch", requireCronSecret, notificationHandler);

const customerSyncHandler = sweepHandler(
  "customer-sync drain",
  processCustomerSyncDrain,
  "customer-sync",
);
router.get("/customer-sync", requireCronSecret, customerSyncHandler);
router.post("/customer-sync", requireCronSecret, customerSyncHandler);

const tokenKeepAliveHandler = sweepHandler(
  "token keep-alive sweep",
  () => processTokenKeepAliveSweep(),
);
router.get("/token-keepalive", requireCronSecret, tokenKeepAliveHandler);
router.post("/token-keepalive", requireCronSecret, tokenKeepAliveHandler);

// After the watchdog, ping the outside check (healthchecks.io) so that Vercel
// Cron itself stopping is noticed too. No ping when the watchdog throws: the
// outside check then goes late and alerts.
const sweepWatchdogHandler = sweepHandler("sweep watchdog", async() => {
  const result = await processSweepWatchdog(async(subject, text) => {
    const apiKey = process.env.SENDGRID_API_KEY;
    if (!apiKey) {
      throw new Error("SENDGRID_API_KEY is required to send the watchdog alert");
    }
    await new EmailService(apiKey).sendPlainEmail(SUPPORT_EMAIL, subject, text);
  });
  await pingHealthcheck(result.stale.length === 0);
  return result;
});
router.get("/sweep-watchdog", requireCronSecret, sweepWatchdogHandler);
router.post("/sweep-watchdog", requireCronSecret, sweepWatchdogHandler);

export { router as queueSweepCronRoutes };
