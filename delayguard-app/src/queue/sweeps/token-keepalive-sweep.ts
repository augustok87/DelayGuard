/**
 * Daily token keep-alive sweep.
 *
 * A shop's legacy token is swapped for an expiring pair only when something
 * asks for a token, and an expiring pair dies once its 90-day refresh token
 * lapses unused. A quiet shop hits both: it would still be on a legacy token
 * when "Admin API token expiry" is turned on, and later it would lose its
 * refresh token. Asking for a token once a day, per installed shop, migrates
 * the first kind and rotates the refresh token of the second (the access token
 * lives an hour, so a daily ask always refreshes).
 *
 * Legacy shops go first, so a run cut short by the time budget still migrates
 * them. One shop's failure never stops the others.
 */
import { query } from "../../database/connection";
import { logger } from "../../utils/logger";
import {
  AccessTokenService,
  ShopTokenRevokedError,
  accessTokenService,
} from "../../services/access-token-service";

export interface TokenKeepAliveStats {
  shopsChecked: number;
  migrated: number;
  errors: number;
  revoked: number;
}

export const TOKEN_KEEPALIVE_BATCH_SIZE = 50;
// 5s headroom under the 30s Vercel function cap; each token call times out at 10s.
const TIME_BUDGET_MS = 15_000;

interface ShopRow {
  shop_domain: string;
  is_legacy: boolean;
}

export async function processTokenKeepAliveSweep(
  service: AccessTokenService = accessTokenService,
): Promise<TokenKeepAliveStats> {
  const startedAt = Date.now();
  const stats: TokenKeepAliveStats = { shopsChecked: 0, migrated: 0, errors: 0, revoked: 0 };

  const shops = await query<ShopRow>(
    `SELECT shop_domain, (refresh_token IS NULL) AS is_legacy
     FROM shops
     WHERE uninstalled_at IS NULL
     ORDER BY (refresh_token IS NULL) DESC, refresh_token_expires_at ASC NULLS FIRST
     LIMIT $1`,
    [TOKEN_KEEPALIVE_BATCH_SIZE],
  );

  for (const shop of shops) {
    if (Date.now() - startedAt > TIME_BUDGET_MS) {
      logger.warn("Token keep-alive time budget exhausted; stopping mid-batch", {
        checked: stats.shopsChecked,
        remaining: shops.length - stats.shopsChecked,
      });
      break;
    }

    stats.shopsChecked++;
    try {
      await service.getValidAccessToken(shop.shop_domain);
      if (shop.is_legacy) {
        stats.migrated++;
      }
    } catch (error) {
      stats.errors++;
      if (error instanceof ShopTokenRevokedError) {
        stats.revoked++;
      }
      logger.error("Token keep-alive failed for shop", error as Error, {
        shopDomain: shop.shop_domain,
      });
    }
  }

  logger.info("Token keep-alive sweep completed", { ...stats });
  return stats;
}
