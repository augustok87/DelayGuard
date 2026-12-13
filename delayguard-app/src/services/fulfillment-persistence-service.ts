/**
 * Fulfillment persistence service
 *
 * Owns the fulfillments-table UPSERT that previously lived inline in
 * routes/webhooks.ts (processFulfillment). Pure persistence — no
 * ShipEngine HTTP, no tracking_events, no orders ETA update (that lives
 * in TrackingIngestService).
 *
 * The internal `orderId` is supplied by the caller (resolved via
 * OrderUpsertService.upsertOrderFromWebhook or .findOrderId) and is the
 * multi-tenant guard — the Shopify-supplied order_id is never trusted
 * directly.
 */
import { query } from "../database/connection";
import { logger } from "../utils/logger";

interface ShopifyTrackingInfo {
  number?: string;
  company?: string;
  url?: string;
}

/**
 * Shopify's webhook fulfillment. Tracking arrives as top-level
 * `tracking_number(s)` / `tracking_company` / `tracking_url(s)` (REST
 * Fulfillment resource). `tracking_info` is the shape of requests TO Shopify;
 * it is still read as a fallback for callers that build payloads that way.
 */
export interface FulfillmentWebhookPayload {
  id: number;
  order_id: number;
  tracking_number?: string | null;
  tracking_numbers?: string[] | null;
  tracking_company?: string | null;
  tracking_url?: string | null;
  tracking_urls?: string[] | null;
  tracking_info?: ShopifyTrackingInfo;
  status?: string;
  shipment_status?: string | null;
}

/** The tracking a webhook fulfillment carries, from whichever shape it uses. */
export function readShopifyTracking(f: FulfillmentWebhookPayload): ShopifyTrackingInfo {
  return {
    number: f.tracking_number || f.tracking_numbers?.[0] || f.tracking_info?.number || undefined,
    company: f.tracking_company || f.tracking_info?.company || undefined,
    url: f.tracking_url || f.tracking_urls?.[0] || f.tracking_info?.url || undefined,
  };
}

export class FulfillmentPersistenceService {
  async upsertFulfillment(
    orderId: number,
    fulfillmentData: FulfillmentWebhookPayload,
  ): Promise<void> {
    const tracking = readShopifyTracking(fulfillmentData);
    try {
      await query(
        `INSERT INTO fulfillments (
           order_id,
           shopify_fulfillment_id,
           tracking_number,
           carrier_code,
           tracking_url,
           status
         ) VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (order_id, shopify_fulfillment_id)
         DO UPDATE SET
           tracking_number = EXCLUDED.tracking_number,
           carrier_code = EXCLUDED.carrier_code,
           tracking_url = EXCLUDED.tracking_url,
           status = EXCLUDED.status,
           updated_at = CURRENT_TIMESTAMP`,
        [
          orderId,
          fulfillmentData.id.toString(),
          tracking.number,
          tracking.company,
          tracking.url,
          fulfillmentData.status || "pending",
        ],
      );
    } catch (error) {
      logger.error(
        "Failed to upsert fulfillment",
        error instanceof Error ? error : new Error(String(error)),
        { orderId, shopifyFulfillmentId: fulfillmentData.id },
      );
      throw error;
    }
  }
}
