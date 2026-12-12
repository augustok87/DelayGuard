/**
 * Access token service: the only place that hands out a shop's Admin API token.
 *
 * Shopify's offline tokens now expire after an hour and are renewed with a
 * rotating refresh token (mandatory for public apps from 2027-01-01). Callers
 * ask getValidAccessToken(shop) for a token that is good right now instead of
 * reading shops.access_token, which may be stale.
 *
 * Three cases, decided by what the shops row holds:
 *   - fresh expiring token  → returned as-is, no network call;
 *   - near or past expiry   → refreshed (grant_type=refresh_token);
 *   - no refresh token      → a legacy non-expiring token, swapped once for an
 *                             expiring pair by token exchange. No merchant is
 *                             involved, and Shopify retires the old token.
 *
 * Concurrent refreshes for one shop are tolerated rather than locked: Shopify
 * keeps a refresh token usable until its successor is used, and repeats the
 * same pair for a repeated migration, so whichever caller stores last still
 * stores a valid pair.
 */
import { query } from "../database/connection";
import { appConfig } from "../config/app-config";
import { logger } from "../utils/logger";

const TOKEN_REQUEST_TIMEOUT_MS = 10_000;
/** Refresh this long before expiry, so a token never dies mid-request. */
const REFRESH_MARGIN_MS = 5 * 60 * 1000;

const TOKEN_EXCHANGE_GRANT = "urn:ietf:params:oauth:grant-type:token-exchange";
const OFFLINE_TOKEN_TYPE = "urn:shopify:params:oauth:token-type:offline-access-token";

export interface ShopTokenSet {
  accessToken: string;
  /** NULL for a non-expiring token. */
  refreshToken: string | null;
  accessTokenExpiresAt: Date | null;
  refreshTokenExpiresAt: Date | null;
}

/** The refresh token is dead; only a merchant re-install can recover. */
export class ShopTokenRevokedError extends Error {
  constructor(shopDomain: string) {
    super(`Shopify refused the refresh token for ${shopDomain}; the shop must re-authorize`);
    this.name = "ShopTokenRevokedError";
  }
}

interface ShopifyTokenResponse {
  access_token?: unknown;
  expires_in?: unknown;
  refresh_token?: unknown;
  refresh_token_expires_in?: unknown;
}

function secondsFrom(nowMs: number, seconds: unknown): Date | null {
  return typeof seconds === "number" && seconds > 0
    ? new Date(nowMs + seconds * 1000)
    : null;
}

/** Shopify's token response (code exchange, refresh or token exchange) → a token set. */
export function tokenSetFromResponse(
  response: ShopifyTokenResponse,
  nowMs: number,
): ShopTokenSet {
  if (typeof response.access_token !== "string" || response.access_token === "") {
    throw new Error("Shopify token response has no access_token");
  }
  return {
    accessToken: response.access_token,
    refreshToken: typeof response.refresh_token === "string" ? response.refresh_token : null,
    accessTokenExpiresAt: secondsFrom(nowMs, response.expires_in),
    refreshTokenExpiresAt: secondsFrom(nowMs, response.refresh_token_expires_in),
  };
}

interface StoredTokenRow {
  access_token: string;
  refresh_token: string | null;
  access_token_expires_at: Date | null;
}

export class AccessTokenService {
  constructor(private readonly now: () => number = Date.now) {}

  async getValidAccessToken(shopDomain: string): Promise<string> {
    const rows = await query<StoredTokenRow>(
      `SELECT access_token, refresh_token, access_token_expires_at
       FROM shops WHERE shop_domain = $1`,
      [shopDomain],
    );
    if (rows.length === 0) {
      throw new Error(`No shop row for ${shopDomain}`);
    }
    const stored = rows[0];

    if (!stored.refresh_token) {
      logger.info("Swapping legacy non-expiring token for an expiring one", { shopDomain });
      return this.replaceToken(shopDomain, {
        grant_type: TOKEN_EXCHANGE_GRANT,
        subject_token: stored.access_token,
        subject_token_type: OFFLINE_TOKEN_TYPE,
        requested_token_type: OFFLINE_TOKEN_TYPE,
        expiring: "1",
      });
    }

    const expiresAtMs = stored.access_token_expires_at
      ? new Date(stored.access_token_expires_at).getTime()
      : 0;
    if (expiresAtMs - this.now() > REFRESH_MARGIN_MS) {
      return stored.access_token;
    }

    return this.replaceToken(shopDomain, {
      grant_type: "refresh_token",
      refresh_token: stored.refresh_token,
    });
  }

  /** Overwrites every token column, so a re-install never keeps a retired refresh token. */
  async storeTokenSet(shopDomain: string, tokenSet: ShopTokenSet): Promise<void> {
    await query(
      `UPDATE shops
       SET access_token = $2,
           refresh_token = $3,
           access_token_expires_at = $4,
           refresh_token_expires_at = $5,
           updated_at = CURRENT_TIMESTAMP
       WHERE shop_domain = $1`,
      [
        shopDomain,
        tokenSet.accessToken,
        tokenSet.refreshToken,
        tokenSet.accessTokenExpiresAt,
        tokenSet.refreshTokenExpiresAt,
      ],
    );
  }

  private async replaceToken(
    shopDomain: string,
    grantParams: Record<string, string>,
  ): Promise<string> {
    const tokenSet = await this.requestToken(shopDomain, grantParams);
    await this.storeTokenSet(shopDomain, tokenSet);
    return tokenSet.accessToken;
  }

  private async requestToken(
    shopDomain: string,
    grantParams: Record<string, string>,
  ): Promise<ShopTokenSet> {
    const controller = new AbortController();
    const timeoutHandle = setTimeout(() => controller.abort(), TOKEN_REQUEST_TIMEOUT_MS);

    try {
      const response = await fetch(`https://${shopDomain}/admin/oauth/access_token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: appConfig.shopify.apiKey,
          client_secret: appConfig.shopify.apiSecret,
          ...grantParams,
        }).toString(),
        signal: controller.signal,
      });

      if (response.status === 401) {
        throw new ShopTokenRevokedError(shopDomain);
      }
      if (!response.ok) {
        throw new Error(
          `Shopify token request (${grantParams.grant_type}) failed: ${response.status} ${response.statusText}`,
        );
      }

      return tokenSetFromResponse((await response.json()) as ShopifyTokenResponse, this.now());
    } catch (error) {
      const failure =
        error instanceof Error && error.name === "AbortError"
          ? new Error(`Shopify token request timed out after ${TOKEN_REQUEST_TIMEOUT_MS}ms`)
          : error instanceof Error
            ? error
            : new Error(String(error));
      logger.error("Shopify token request failed", failure, {
        shopDomain,
        grantType: grantParams.grant_type,
      });
      throw failure;
    } finally {
      clearTimeout(timeoutHandle);
    }
  }
}

export const accessTokenService = new AccessTokenService();
