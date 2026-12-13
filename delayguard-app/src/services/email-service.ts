// Default import, NOT `import * as`. @sendgrid/mail exports an instance of
// MailService, so setApiKey/send live on the prototype. Under
// `module: commonjs`, `import * as` compiles to __importStar, which copies
// only OWN enumerable properties and silently drops both — every send then
// threw "sgMail.setApiKey is not a function" in production (§6 R14).
import sgMail from "@sendgrid/mail";
import { OrderInfo, DelayDetails } from "../types";
import { PingResult, PING_TIMEOUT_MS } from "./ping-result";
import { formatOrderNumber } from "../utils/order-number";

/**
 * Dev/test-only stand-in. Production must set SENDGRID_DELAY_TEMPLATE_ID to
 * the real dynamic-template ID — create it once with
 * `npm run sendgrid:create-template` (Launch WS-E, task E1).
 */
const PLACEHOLDER_TEMPLATE_ID = "d-delay-notification-template";

/**
 * Resolve the SendGrid dynamic-template ID from the environment.
 * Fails loudly in production when unset — sending with the placeholder ID
 * would 400 at SendGrid and silently drop every delay notification.
 */
function resolveDelayTemplateId(): string {
  const configured = process.env.SENDGRID_DELAY_TEMPLATE_ID?.trim();
  if (configured) {
    return configured;
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "SENDGRID_DELAY_TEMPLATE_ID is not set. Refusing to send delay emails " +
        "with the placeholder template in production. Create the template once " +
        "with `npm run sendgrid:create-template` and set the printed d-… ID " +
        "as SENDGRID_DELAY_TEMPLATE_ID.",
    );
  }
  return PLACEHOLDER_TEMPLATE_ID;
}

/**
 * Dev/test-only stand-in. `.example` is reserved by RFC 2606, so unlike the
 * `delayguard.app` this replaces, it can never collide with a real domain
 * someone else owns.
 */
const PLACEHOLDER_FROM_ADDRESS = "noreply@delayguard.example";

/**
 * Resolve the From address from the environment (LAUNCH_PLAN R1).
 *
 * This was hardcoded to `noreply@delayguard.app` from the first commit,
 * four months before that domain was registered — and it was registered by
 * someone we cannot identify. SendGrid rejects any From address that is not
 * a verified sender identity, and a domain you do not control cannot be
 * verified, so the hardcoded value made the only launch-critical channel
 * unusable.
 *
 * Fails loudly in production when unset, matching `resolveDelayTemplateId`:
 * a refused send names its own cause, a silently bouncing one does not.
 */
export function resolveFromAddress(): string {
  const configured = process.env.SENDGRID_FROM_EMAIL?.trim();
  if (configured) {
    return configured;
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "SENDGRID_FROM_EMAIL is not set. Refusing to send delay emails from " +
        "a placeholder address in production. Set it to an address on a " +
        "domain authenticated in SendGrid (Settings → Sender Authentication).",
    );
  }
  return PLACEHOLDER_FROM_ADDRESS;
}

/**
 * Shown when the order has no estimated delivery date (§6 R18 defect 2).
 *
 * The live template renders `<strong>New estimated delivery:</strong>
 * {{newDeliveryDate}}` unconditionally, so an empty value leaves the merchant
 * reading a label with nothing after it — which is what the first real
 * delivered email did. Warehouse delays on unfulfilled orders legitimately
 * have no ETA, so the honest answer is to say so rather than invent a date.
 */
const NO_DELIVERY_ESTIMATE = "Not yet available";

/**
 * Deadline for a live send (CLAUDE.md third-party invariant). The notification
 * sweep runs inside a Vercel function capped at 30s and works through a batch,
 * so one unanswered send would otherwise consume the whole invocation and take
 * every later alert in the batch down with it.
 *
 * The SendGrid SDK accepts no AbortSignal, so this races the send against a
 * rejecting timer rather than cancelling it — the same shape `ping()` in
 * sms-service.ts uses for Twilio. The request keeps running upstream; what
 * matters is that we stop waiting and throw, so BullMQ's `attempts: 3`
 * exponential backoff gets its turn.
 */
const SEND_TIMEOUT_MS = 10_000;

export interface SendDelayEmailOptions {
  /**
   * Greeting name for the template's {{recipientName}} merge field.
   * Defaults to the order's customer name; merchant-routed alerts
   * (warehouse delays) pass the merchant's name instead (WS-E, task E3).
   */
  recipientName?: string;
  /**
   * "merchant" sends the merchant-facing warehouse email, written in code;
   * anything else uses the customer SendGrid template.
   */
  audience?: "customer" | "merchant";
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function adminOrderUrl(shopDomain: string, shopifyOrderId: string): string {
  const storeHandle = shopDomain.replace(/\.myshopify\.com$/i, "");
  return `https://admin.shopify.com/store/${encodeURIComponent(storeHandle)}/orders/${encodeURIComponent(shopifyOrderId)}`;
}

/**
 * The warehouse-delay email, written to the merchant (v1.95). It used to go
 * through the customer template, which read like a note to a shopper and
 * showed the raw "WAREHOUSE_DELAY" code. Built in code because changing the
 * SendGrid template needs a Full-Access key the app does not hold.
 */
export function buildMerchantWarehouseEmail(
  orderInfo: OrderInfo,
  delayDetails: DelayDetails,
  recipientName: string,
): { subject: string; text: string; html: string } {
  const order = `#${formatOrderNumber(orderInfo.orderNumber)}`;
  const days = `${delayDetails.delayDays} ${delayDetails.delayDays === 1 ? "day" : "days"}`;
  const link = adminOrderUrl(orderInfo.shopDomain, orderInfo.id);
  // Guest orders store the literal "Unknown" (customer_name is NOT NULL).
  const name = orderInfo.customerName?.trim();
  const customer = name && name !== "Unknown" ? name : null;

  const subject = `Order ${order} hasn't shipped after ${days}`;
  const lines = [
    `Hi ${recipientName},`,
    `Order ${order}${customer ? ` from ${customer}` : ""} has been waiting to ship for ${days}.`,
    "Your customer hasn't been told about this. Shipping it, or sending them a quick update, can save you a \"where's my order?\" email.",
    `Open the order in Shopify: ${link}`,
    "DelayGuard",
    "You get this because warehouse delay alerts are on in DelayGuard.",
  ];
  const text = lines.join("\n\n");

  const p = (body: string): string => `<p>${body}</p>`;
  const html = [
    p(`Hi ${escapeHtml(recipientName)},`),
    p(`Order <strong>${escapeHtml(order)}</strong>${customer ? ` from ${escapeHtml(customer)}` : ""} has been waiting to ship for <strong>${escapeHtml(days)}</strong>.`),
    p("Your customer hasn&#39;t been told about this. Shipping it, or sending them a quick update, can save you a &quot;where&#39;s my order?&quot; email."),
    p(`<a href="${escapeHtml(link)}">Open order ${escapeHtml(order)} in Shopify</a>`),
    p("DelayGuard"),
    `<p style="color:#6b7280;font-size:12px">You get this because warehouse delay alerts are on in DelayGuard.</p>`,
  ].join("\n");

  return { subject, text, html };
}

export class EmailService {
  private apiKey: string;

  constructor(apiKey: string) {
    this.apiKey = apiKey;
    sgMail.setApiKey(apiKey);
  }

  async sendDelayEmail(
    email: string,
    orderInfo: OrderInfo,
    delayDetails: DelayDetails,
    options?: SendDelayEmailOptions,
  ): Promise<void> {
    if (options?.audience === "merchant") {
      const merchantEmail = buildMerchantWarehouseEmail(
        orderInfo,
        delayDetails,
        options.recipientName ?? "there",
      );
      await this.sendWithTimeout({
        to: email,
        from: resolveFromAddress(),
        ...merchantEmail,
      });
      return;
    }

    const msg = {
      to: email,
      from: resolveFromAddress(),
      templateId: resolveDelayTemplateId(),
      dynamicTemplateData: {
        recipientName: options?.recipientName ?? orderInfo.customerName,
        customerName: orderInfo.customerName,
        // The template renders `#{{orderNumber}}`; orders.order_number already
        // carries Shopify's `#` prefix (§6 R18 defect 1).
        orderNumber: formatOrderNumber(orderInfo.orderNumber),
        newDeliveryDate: delayDetails.estimatedDelivery?.trim()
          ? delayDetails.estimatedDelivery
          : NO_DELIVERY_ESTIMATE,
        trackingNumber: delayDetails.trackingNumber,
        trackingUrl: delayDetails.trackingUrl,
        delayDays: delayDetails.delayDays,
        delayReason: delayDetails.delayReason,
      },
    };

    await this.sendWithTimeout(msg);
  }

  /** A plain-text email with no template, for operational alerts. */
  async sendPlainEmail(to: string, subject: string, text: string): Promise<void> {
    await this.sendWithTimeout({ to, from: resolveFromAddress(), subject, text });
  }

  private async sendWithTimeout(
    msg: Parameters<typeof sgMail.send>[0],
  ): Promise<void> {
    let timeoutHandle: NodeJS.Timeout | undefined;

    try {
      const timedOut = new Promise<never>((_resolve, reject) => {
        timeoutHandle = setTimeout(
          () =>
            reject(
              new Error(`SendGrid send timed out after ${SEND_TIMEOUT_MS}ms`),
            ),
          SEND_TIMEOUT_MS,
        );
      });

      await Promise.race([sgMail.send(msg), timedOut]);
    } catch (error) {
      throw new Error(`Failed to send email: ${error}`);
    } finally {
      clearTimeout(timeoutHandle);
    }
  }

  async ping(): Promise<PingResult> {
    const startTime = Date.now();
    const controller = new AbortController();
    const timeoutHandle = setTimeout(() => controller.abort(), PING_TIMEOUT_MS);

    try {
      // /v3/scopes, not /v3/user/profile (§6 R23). The production key is
      // Restricted-Access `mail.send` only, so it gets 403 from /v3/user/profile
      // — a real rejection, which graded SendGrid "degraded" forever and made
      // /monitoring/health return 503 on a working integration. /v3/scopes
      // answers for any valid key, which is the question a liveness probe is
      // actually asking. Verified live: 403 vs 200 with the same key.
      const response = await fetch("https://api.sendgrid.com/v3/scopes", {
        headers: { Authorization: `Bearer ${this.apiKey}` },
        signal: controller.signal,
      });
      const latencyMs = Date.now() - startTime;
      if (response.ok) {
        return { status: "healthy", latencyMs };
      }
      return {
        status: "degraded",
        latencyMs,
        error: `HTTP ${response.status}: ${response.statusText}`,
      };
    } catch (error) {
      const latencyMs = Date.now() - startTime;
      if (error instanceof Error && error.name === "AbortError") {
        return {
          status: "unhealthy",
          latencyMs,
          error: `timeout after ${PING_TIMEOUT_MS}ms`,
        };
      }
      return {
        status: "unhealthy",
        latencyMs,
        error: error instanceof Error ? error.message : String(error),
      };
    } finally {
      clearTimeout(timeoutHandle);
    }
  }
}
