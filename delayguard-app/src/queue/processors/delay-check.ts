import { Job } from 'bullmq';
import { logger } from '../../utils/logger';
import { CarrierService } from '../../services/carrier-service';
import { DelayDetectionService, checkWarehouseDelay, checkTransitDelay } from '../../services/delay-detection-service';
import { query } from '../../database/connection';
import { addNotificationJob } from '../setup';
import { PriorityScoreService } from '../../services/priority-score-service';
import { resolveTrackingUrl } from '../../utils/tracking-url';

// "Stuck in Transit" = the merchant's warehouse threshold + this many days,
// as the settings screen states (SettingsCard "auto-calculated").
const TRANSIT_EXTRA_DAYS = 5;

interface DelayCheckJobData {
  orderId: number;
  trackingNumber: string;
  carrierCode: string;
  shopDomain: string;
}

export async function processDelayCheck(job: Job<DelayCheckJobData>): Promise<void> {
  const { orderId, trackingNumber, carrierCode, shopDomain } = job.data;

  try {
    logger.info(`🔍 Processing 3-rule delay check for order ${orderId}`);

    // Get order details with all 3 threshold settings + Phase 2.1 fields.
    // Schema truth: threshold/flag columns live on app_settings (see
    // runMigrations in database/connection.ts); shops only carries the
    // merchant contact columns. Reading flags off the shops alias is
    // runtime-fatal in production ("column s.email_enabled does not exist").
    //
    // The merchant sets ONE number in the dashboard, saved to
    // delay_threshold_days; the settings screen promises "Stuck in Transit" is
    // that number + TRANSIT_EXTRA_DAYS. Nothing writes warehouse_delay_days or
    // transit_delay_days, so they are only the fallback for a NULL setting.
    const orderResult = await query(
      `SELECT o.*,
              COALESCE(st.delay_threshold_days, st.warehouse_delay_days) AS warehouse_delay_days,
              st.carrier_delay_days,
              COALESCE(st.delay_threshold_days + $2, st.transit_delay_days) AS transit_delay_days,
              st.email_enabled,
              st.sms_enabled,
              s.merchant_email,
              s.merchant_phone,
              s.merchant_name,
              st.warehouse_delays_enabled,
              st.carrier_delays_enabled,
              st.transit_delays_enabled
       FROM orders o
       JOIN shops s ON o.shop_id = s.id
       JOIN app_settings st ON st.shop_id = o.shop_id
       WHERE o.id = $1`,
      [orderId, TRANSIT_EXTRA_DAYS],
    );

    if (orderResult.length === 0) {
      throw new Error(`Order ${orderId} not found`);
    }

    const order = orderResult[0] as {
      id: string;
      order_number: string;
      customer_name: string;
      customer_email: string;
      customer_phone: string;
      status: string;
      created_at: Date;
      tracking_status: string | null;
      last_tracking_update: Date | null;
      tracking_number: string;
      carrier_code: string;
      warehouse_delay_days: number;
      carrier_delay_days: number;
      transit_delay_days: number;
      email_enabled: boolean;
      sms_enabled: boolean;
      // Phase 2.1: Notification routing fields
      merchant_email: string | null;
      merchant_phone: string | null;
      merchant_name: string | null;
      warehouse_delays_enabled: boolean;
      carrier_delays_enabled: boolean;
      transit_delays_enabled: boolean;
    };

    let delayDetected = false;
    let triggeredDelayResult: { delayDays?: number; delayReason?: string; estimatedDelivery?: string; originalDelivery?: string } | null = null;
    // §6 R17: the notification job must name the alert row it completes, not
    // just the order. Three rules can each store an alert on the same order in
    // one pass, so the id has to travel with the result that wins.
    let triggeredAlertId: number | undefined;
    let trackingInfo: Awaited<ReturnType<typeof CarrierService.prototype.getTrackingInfo>> | null = null;
    let delayType: 'WAREHOUSE_DELAY' | 'CARRIER_DELAY' | 'TRANSIT_DELAY' | null = null;

    // RULE 1: Check for Warehouse Delays (unfulfilled orders) - only if enabled
    if (order.warehouse_delays_enabled) {
      logger.info(`🏭 Checking Rule 1: Warehouse Delays (threshold: ${order.warehouse_delay_days} days)`);
      const warehouseDelayResult = await checkWarehouseDelay(
        {
          id: parseInt(order.id),
          status: order.status,
          created_at: order.created_at,
        },
        order.warehouse_delay_days || 2,
      );

      if (warehouseDelayResult.isDelayed) {
        logger.info(`⚠️ RULE 1 TRIGGERED: Warehouse delay detected (${warehouseDelayResult.delayDays} days)`);
        const alertId = await storeDelayAlert(parseInt(order.id), warehouseDelayResult);
        delayDetected = true;
        triggeredDelayResult = warehouseDelayResult;
        triggeredAlertId = alertId;
        delayType = 'WAREHOUSE_DELAY';
      }
    } else {
      logger.info(`⏭️  RULE 1 SKIPPED: Warehouse delays disabled for this shop`);
    }

    // RULE 2 & 3: Check carrier delays only if order has been shipped
    if (trackingNumber && carrierCode) {
      // Initialize services
      const carrierService = new CarrierService();
      const delayDetectionService = new DelayDetectionService(order.carrier_delay_days || 1);

      // Get tracking information from carrier.
      //
      // §6 R25: this call is the ONLY part of the processor that needs a
      // carrier, and RULES 2 and 3 are the only rules that need it. RULE 1
      // (warehouse) compares the order's own age against a threshold and is
      // already complete by this point — its alert row is persisted. An
      // unguarded throw here sailed past the dispatch at the end of the
      // function and discarded that result.
      //
      // Not hypothetical: §6 R24 proves ShipEngine currently refuses
      // /v1/tracking on this account's plan, and getTrackingInfo turns the
      // 401 into a thrown "Invalid API key" — so every order carrying a
      // tracking number aborted its whole delay check, including the one rule
      // that would still have worked.
      //
      // The boundary is deliberately narrow: it wraps the carrier call ONLY.
      // A database or scoring failure still propagates so BullMQ's attempts:3
      // retries it. Carrier data is re-fetched on the next sweep anyway, so
      // skipping RULES 2-3 for one tick costs a delay in detection, never a
      // lost detection.
      try {
        // The shop is what the Pro plan gate checks; without it the budget
        // refuses every tracker and RULE 2 never runs (v1.106).
        trackingInfo = await carrierService.getTrackingInfo(trackingNumber, carrierCode, shopDomain);
      } catch (trackingError) {
        logger.warn(
          `⚠️ Carrier tracking unavailable for order ${orderId} — skipping RULES 2 and 3 this tick`,
          {
            orderId,
            trackingNumber,
            carrierCode,
            error:
              trackingError instanceof Error
                ? trackingError.message
                : String(trackingError),
          },
        );
        trackingInfo = null;
      }

      // RULE 2: Check for Carrier Reported Delays - only if enabled AND the
      // carrier actually answered (§6 R25).
      if (trackingInfo && order.carrier_delays_enabled) {
        logger.info(`🚚 Checking Rule 2: Carrier Reported Delays (threshold: ${order.carrier_delay_days} days)`);
        const carrierDelayResult = await delayDetectionService.checkForDelays(trackingInfo);

        if (carrierDelayResult.isDelayed) {
          logger.info(`⚠️ RULE 2 TRIGGERED: Carrier delay detected (${carrierDelayResult.delayReason})`);
          const alertId = await storeDelayAlert(parseInt(order.id), carrierDelayResult);
          delayDetected = true;
          // Only override if warehouse delay wasn't already triggered
          if (!triggeredDelayResult) {
            triggeredDelayResult = carrierDelayResult;
            triggeredAlertId = alertId;
            delayType = 'CARRIER_DELAY';
          }
        }
      } else {
        logger.info(`⏭️  RULE 2 SKIPPED: Carrier delays disabled for this shop`);
      }

      // RULE 3: Check for Stuck in Transit - only if enabled
      if (order.transit_delays_enabled) {
        logger.info(`📦 Checking Rule 3: Stuck in Transit (threshold: ${order.transit_delay_days} days)`);
        const transitDelayResult = await checkTransitDelay(
          {
            id: parseInt(order.id),
            tracking_status: order.tracking_status,
            last_tracking_update: order.last_tracking_update,
          },
          order.transit_delay_days || 7,
        );

        if (transitDelayResult.isDelayed) {
          logger.info(`⚠️ RULE 3 TRIGGERED: Stuck in transit delay detected (${transitDelayResult.delayDays} days)`);
          const alertId = await storeDelayAlert(parseInt(order.id), transitDelayResult);
          delayDetected = true;
          // Only override if no other delay was triggered
          if (!triggeredDelayResult) {
            triggeredDelayResult = transitDelayResult;
            triggeredAlertId = alertId;
            delayType = 'TRANSIT_DELAY';
          }
        }
      } else {
        logger.info(`⏭️  RULE 3 SKIPPED: Transit delays disabled for this shop`);
      }
    }

    // Send notification if ANY delay detected and notifications enabled
    if (delayDetected && triggeredDelayResult && delayType && (order.email_enabled || order.sms_enabled)) {
      // Real tracking URL (WS-E task E2): the fulfillment's stored
      // carrier-provided tracking_url wins; otherwise build a carrier-pattern
      // deep link from carrier_code + tracking number. Empty string when the
      // order is unfulfilled (warehouse delays have nothing to track yet).
      let storedTrackingUrl: string | null = null;
      if (trackingNumber) {
        const fulfillmentRows = await query<{ tracking_url: string | null }>(
          `SELECT tracking_url FROM fulfillments
           WHERE order_id = $1 AND tracking_number = $2
           ORDER BY updated_at DESC LIMIT 1`,
          [parseInt(order.id), trackingNumber],
        );
        storedTrackingUrl = fulfillmentRows[0]?.tracking_url ?? null;
      }
      const trackingUrl = resolveTrackingUrl(
        storedTrackingUrl,
        carrierCode || order.carrier_code,
        trackingNumber,
      );

      // Best-effort: BullMQ does not run on Vercel, so this throws there. The
      // alert row above is what the DB-driven notification sweep sends.
      try {
        await addNotificationJob({
          alertId: triggeredAlertId,
          orderId: parseInt(order.id),
          delayDetails: {
            estimatedDelivery: triggeredDelayResult.estimatedDelivery || '',
            trackingNumber: trackingNumber || '',
            trackingUrl: trackingUrl || '',
            delayDays: triggeredDelayResult.delayDays || 0,
            delayReason: triggeredDelayResult.delayReason || 'UNKNOWN',
          },
          delayType,
          // Phase 2.1: Route to merchant for warehouse delays, customer for carrier/transit delays
          merchantEmail: delayType === 'WAREHOUSE_DELAY' ? order.merchant_email : undefined,
          merchantPhone: delayType === 'WAREHOUSE_DELAY' ? order.merchant_phone : undefined,
          merchantName: delayType === 'WAREHOUSE_DELAY' ? order.merchant_name : undefined,
          customerEmail: delayType !== 'WAREHOUSE_DELAY' ? order.customer_email : undefined,
          customerPhone: delayType !== 'WAREHOUSE_DELAY' ? order.customer_phone : undefined,
          shopDomain,
        });
      } catch (error) {
        logger.info('Notification left to the cron sweep', {
          orderId,
          alertId: triggeredAlertId,
          reason: (error as Error).message,
        });
      }
    }

    if (!delayDetected) {
      logger.info(`✅ No delays detected for order ${orderId} (all 3 rules checked)`);
    }

    // Update order status
    await query(
      `UPDATE orders SET updated_at = CURRENT_TIMESTAMP WHERE id = $1`,
      [orderId],
    );

  } catch (error) {
    logger.error('Error processing delay check', error as Error);
    throw error;
  }
}

/**
 * Store delay alert in database
 *
 * Phase 2.1.b: also computes + persists the priority score for the new
 * alert via PriorityScoreService.scoreAlert. Scoring is best-effort —
 * failures are logged and swallowed so the alert still exists and the
 * downstream notification still fires. If scoring failures propagated to
 * BullMQ, the retry would re-INSERT a duplicate alert (delay_alerts has
 * no unique constraint that ON CONFLICT could match — known limitation
 * outside this slice's scope). Phase 2.2.c will introduce a re-score job
 * triggered at the end of customer-sync.ts to heal unscored alerts.
 */
async function storeDelayAlert(orderId: number, delayResult: { delayDays?: number; delayReason?: string; originalDelivery?: string; estimatedDelivery?: string }): Promise<number | undefined> {
  const rows = await query<{ id: number }>(
    `INSERT INTO delay_alerts (
      order_id,
      delay_days,
      estimated_delay_days,
      delay_reason,
      original_delivery_date,
      estimated_delivery_date
    ) VALUES ($1, $2, $3, $4, $5, $6)
    ON CONFLICT DO NOTHING
    RETURNING id`,
    [
      orderId,
      delayResult.delayDays || 0,
      // Denormalized display copy read by the dashboard (api-mappers reads
      // estimated_delay_days). Kept equal to delay_days at creation.
      delayResult.delayDays || 0,
      delayResult.delayReason || 'UNKNOWN',
      delayResult.originalDelivery,
      delayResult.estimatedDelivery,
    ],
  );

  const newAlertId = rows[0]?.id;
  if (newAlertId === undefined) return undefined;

  try {
    const priorityScoreService = new PriorityScoreService();
    await priorityScoreService.scoreAlert(newAlertId);
  } catch (scoringError) {
    logger.warn(
      'Priority scoring failed (alert remains unscored, Phase 2.2.c re-score will heal)',
      {
        alertId: newAlertId,
        error: scoringError instanceof Error ? scoringError.message : String(scoringError),
      },
    );
  }

  return newAlertId;
}
