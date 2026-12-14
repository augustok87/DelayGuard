import { logger } from "./logger";
import type { CdnAppBridge } from "../types/app-bridge";
import type { OrderTracking } from "../types";

/**
 * Authenticated API Client for Shopify Embedded Apps
 *
 * This client automatically:
 * 1. Retrieves session tokens from App Bridge
 * 2. Includes the token in Authorization headers
 * 3. Handles token refresh automatically
 * 4. Returns each response body inside ApiResponse<T> with `data: unknown` —
 *    callers must narrow (`isAlertRow(r.data)`, Zod parse, etc.) per Wave 3.4
 *    typing-hygiene rule. Wire shape is the snake_case MerchantApiService
 *    output; v1.38 camelCase migration is the separate-PR fix.
 *
 * @see https://shopify.dev/docs/apps/auth/oauth/session-tokens
 */

interface ApiClientConfig {
  baseUrl?: string;
  app?: CdnAppBridge;
}

export interface TestAlertPayload {
  delayType: "warehouse" | "carrier" | "transit";
  channels?: Array<"email" | "sms">;
  recipientEmail?: string | null;
  recipientPhone?: string | null;
}

export interface TestAlertResponse {
  channelsAttempted: Array<"email" | "sms">;
  recipientEmail: string | null;
  recipientPhone: string | null;
}

interface ApiResponse<T> {
  success: boolean;
  data?: T;
  error?: string;
  code?: string;
  message?: string;
  count?: number;
}

class ApiClient {
  private baseUrl: string;
  private app: CdnAppBridge | undefined;

  constructor(config: ApiClientConfig = {}) {
    this.baseUrl = config.baseUrl || "/api";
    this.app = config.app;
  }

  /**
   * Supply the App Bridge global explicitly. `getToken` prefers the live
   * `window.shopify` and only falls back to this, so it is a convenience for
   * React and for tests rather than a prerequisite.
   */
  setApp(app: CdnAppBridge) {
    this.app = app;
    logger.debug("App Bridge instance set for API client");
  }

  /**
   * Get session token from App Bridge
   * This token is a JWT that proves the request is coming from Shopify
   */
  private async getToken(): Promise<string | null> {
    // The CDN App Bridge global is the only session-token source. It is read
    // live on every request rather than captured once, because app-bridge.js
    // installs it independently of React's mount order.
    const bridge =
      (globalThis as { shopify?: Partial<CdnAppBridge> }).shopify ?? this.app;

    if (!bridge || typeof bridge.idToken !== "function") {
      logger.error(
        "App Bridge global unavailable — cannot mint a session token, so this request would be unauthenticated",
      );
      return null;
    }

    try {
      return await bridge.idToken();
    } catch (error) {
      logger.error("App Bridge idToken() failed", error as Error);
      return null;
    }
  }

  /**
   * Make an authenticated API request
   */
  private async request<T>(
    endpoint: string,
    options: RequestInit = {},
  ): Promise<ApiResponse<T>> {
    try {
      const token = await this.getToken();
      const url = `${this.baseUrl}${endpoint}`;

      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        ...(options.headers as Record<string, string>),
      };

      // Add Authorization header if we have a token
      if (token) {
        headers["Authorization"] = `Bearer ${token}`;
      }

      logger.debug("Making API request", {
        method: options.method || "GET",
        url,
        hasToken: !!token,
      });

      const response = await fetch(url, {
        ...options,
        headers,
      });

      const data = await response.json();

      if (!response.ok) {
        logger.warn("API request failed", {
          status: response.status,
          statusText: response.statusText,
          error: data.error,
        });

        return {
          success: false,
          error: data.error || data.message || "Request failed",
          code: data.code,
        };
      }

      logger.debug("API request successful", { url });

      return {
        success: true,
        ...data,
      };
    } catch (error) {
      logger.error("API request error", error as Error, { endpoint });

      return {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
      };
    }
  }

  // ========== API Methods ==========

  /**
   * GET /api/alerts
   * Fetch all delay alerts for the authenticated shop.
   * Wire shape: snake_case `AlertRow[]` from MerchantApiService — caller narrows.
   */
  async getAlerts() {
    return this.request<unknown[]>("/alerts");
  }

  /**
   * GET /api/orders
   * Fetch orders with optional limit.
   * Wire shape: snake_case `OrderRow[]` from MerchantApiService — caller narrows.
   */
  async getOrders(limit?: number) {
    const query = limit ? `?limit=${limit}` : "";
    return this.request<unknown[]>(`/orders${query}`);
  }

  /**
   * GET /api/orders/:id/tracking
   * One order's carrier tracking and events (v1.104).
   */
  async getOrderTracking(orderId: string) {
    return this.request<OrderTracking>(`/orders/${encodeURIComponent(orderId)}/tracking`);
  }

  /**
   * GET /api/settings
   * Fetch app settings for the authenticated shop.
   * Wire shape: snake_case `AppSettingsRow` from MerchantApiService — caller narrows.
   */
  async getSettings() {
    return this.request<unknown>("/settings");
  }

  /**
   * PUT /api/settings
   * Update app settings. Body shape: `UpdateSettingsInput` (caller's responsibility).
   */
  async updateSettings(settings: Record<string, unknown>) {
    return this.request<unknown>("/settings", {
      method: "PUT",
      body: JSON.stringify(settings),
    });
  }

  /**
   * GET /api/merchant-settings
   * Merchant contact details (and delay-type toggles). camelCase on the wire.
   */
  async getMerchantSettings() {
    return this.request<unknown>("/merchant-settings");
  }

  /**
   * PUT /api/merchant-settings
   * Update merchant contact details (and Phase 2.6 delay-type toggles).
   *
   * Deliberately a SEPARATE call from `updateSettings`: `PUT /api/settings`
   * reads only the four `app_settings` columns and silently ignores contact
   * fields, so routing them there reported success and persisted nothing
   * (LAUNCH_PLAN §6 R12). Body is camelCase — unlike /settings, which is
   * snake_case — matching the route's own parsing.
   */
  async updateMerchantSettings(settings: Record<string, unknown>) {
    return this.request<unknown>("/merchant-settings", {
      method: "PUT",
      body: JSON.stringify(settings),
    });
  }

  /**
   * PUT /api/alerts/:id/status
   * Persist the merchant's triage status for one alert
   * (active | resolved | dismissed). Backs the dashboard resolve/dismiss
   * actions so they survive a reload.
   */
  async updateAlertStatus(
    id: string,
    status: "active" | "resolved" | "dismissed",
  ) {
    return this.request<unknown>(`/alerts/${id}/status`, {
      method: "PUT",
      body: JSON.stringify({ status }),
    });
  }

  /**
   * GET /api/analytics
   * Fetch analytics summary.
   * Wire shape: `AnalyticsSummary` from MerchantApiService — caller narrows.
   */
  async getAnalytics() {
    return this.request<{
      alerts: unknown;
      orders: unknown;
    }>("/analytics");
  }

  /**
   * GET /api/shop
   * Fetch shop information.
   * Wire shape: snake_case `ShopInfo` from MerchantApiService — caller narrows.
   */
  async getShop() {
    return this.request<unknown>("/shop");
  }

  /**
   * GET /api/plan
   * The shop's live Shopify plan tier ("free" | "pro" | "enterprise").
   */
  async getPlan() {
    return this.request<{ plan: string }>("/plan");
  }

  /**
   * POST /api/test-alert
   * Dispatch a sample delay alert to the merchant's configured contact
   * (Phase 2.1.e endpoint; dry-run — no DB write, no queue enqueue).
   */
  async testAlert(payload: TestAlertPayload) {
    return this.request<TestAlertResponse>("/test-alert", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }

  /**
   * GET /api/health
   * Check API health (no authentication required).
   */
  async health() {
    return this.request<{ status: string; timestamp: string }>("/health");
  }
}

// Export a singleton instance
export const apiClient = new ApiClient();

// Export the class for testing
export { ApiClient };
export type { ApiResponse };
