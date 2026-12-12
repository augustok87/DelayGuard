/**
 * Expiring offline access tokens (Shopify deadline 2027-01-01).
 *
 * Shopify now issues offline tokens that expire after an hour, paired with a
 * rotating 90-day refresh token. Every Admin API caller must ask for a token
 * that is valid right now instead of reading shops.access_token directly.
 *
 * pg-mem with the production schema, because the claims are about what was
 * stored (.claude/rules/tests.md, R17).
 */
jest.mock('pg', () => require('../helpers/pg-mem-schema').createMemPg());

import { applyProductionSchema, selectRows, execSql } from '../helpers/pg-mem-schema';
import { AccessTokenService, ShopTokenRevokedError } from '../../services/access-token-service';

jest.mock('../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
  logInfo: jest.fn(),
  logError: jest.fn(),
  logWarn: jest.fn(),
}));

const SHOP = 'delayguard-dev.myshopify.com';
const NOW = new Date('2026-12-12T12:00:00Z').getTime();
const MINUTE_MS = 60 * 1000;

const OFFLINE_TOKEN_TYPE = 'urn:shopify:params:oauth:token-type:offline-access-token';
const TOKEN_EXCHANGE_GRANT = 'urn:ietf:params:oauth:grant-type:token-exchange';

beforeAll(applyProductionSchema);

interface StoredTokens {
  access_token: string;
  refresh_token: string | null;
  access_token_expires_at: Date | null;
  refresh_token_expires_at: Date | null;
}

function storedTokens(): StoredTokens {
  return selectRows<StoredTokens>(
    `SELECT access_token, refresh_token, access_token_expires_at, refresh_token_expires_at
     FROM shops WHERE shop_domain = '${SHOP}'`,
  )[0];
}

function seedShop(tokens: {
  accessToken: string;
  refreshToken?: string;
  accessTokenExpiresAt?: Date;
}): void {
  const refresh = tokens.refreshToken ? `'${tokens.refreshToken}'` : 'NULL';
  const expiresAt = tokens.accessTokenExpiresAt
    ? `'${tokens.accessTokenExpiresAt.toISOString()}'`
    : 'NULL';
  execSql(`INSERT INTO shops (id, shop_domain, access_token, scope, refresh_token, access_token_expires_at)
           VALUES (1, '${SHOP}', '${tokens.accessToken}', ARRAY['read_orders'], ${refresh}, ${expiresAt})`);
}

function shopifyAnswers(body: Record<string, unknown>, status = 200): void {
  mockFetch.mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Unauthorized',
    json: async() => body,
  });
}

function sentForm(): URLSearchParams {
  const [, options] = mockFetch.mock.calls[0];
  return new URLSearchParams(options.body as string);
}

const NEW_TOKEN_PAIR = {
  access_token: 'shpat_fresh',
  scope: 'read_orders',
  expires_in: 3600,
  refresh_token: 'shprt_next',
  refresh_token_expires_in: 7776000,
};

let mockFetch: jest.Mock;
let service: AccessTokenService;

beforeEach(() => {
  execSql(`DELETE FROM shops`);
  mockFetch = jest.fn();
  global.fetch = mockFetch as unknown as typeof fetch;
  service = new AccessTokenService(() => NOW);
});

describe('getValidAccessToken', () => {
  it('returns the stored token without calling Shopify while it is still fresh', async() => {
    seedShop({
      accessToken: 'shpat_current',
      refreshToken: 'shprt_current',
      accessTokenExpiresAt: new Date(NOW + 30 * MINUTE_MS),
    });

    await expect(service.getValidAccessToken(SHOP)).resolves.toBe('shpat_current');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('refreshes a token that expires within the safety margin, and stores the rotated pair', async() => {
    seedShop({
      accessToken: 'shpat_old',
      refreshToken: 'shprt_current',
      accessTokenExpiresAt: new Date(NOW + 2 * MINUTE_MS),
    });
    shopifyAnswers(NEW_TOKEN_PAIR);

    await expect(service.getValidAccessToken(SHOP)).resolves.toBe('shpat_fresh');

    const [url] = mockFetch.mock.calls[0];
    expect(url).toBe(`https://${SHOP}/admin/oauth/access_token`);
    expect(sentForm().get('grant_type')).toBe('refresh_token');
    expect(sentForm().get('refresh_token')).toBe('shprt_current');

    const stored = storedTokens();
    expect(stored.access_token).toBe('shpat_fresh');
    expect(stored.refresh_token).toBe('shprt_next');
    expect(new Date(stored.access_token_expires_at as Date).getTime()).toBe(NOW + 3600 * 1000);
    expect(new Date(stored.refresh_token_expires_at as Date).getTime()).toBe(NOW + 7776000 * 1000);
  });

  it('swaps a legacy non-expiring token for an expiring pair, with no merchant involved', async() => {
    seedShop({ accessToken: 'shpat_legacy' });
    shopifyAnswers(NEW_TOKEN_PAIR);

    await expect(service.getValidAccessToken(SHOP)).resolves.toBe('shpat_fresh');

    const form = sentForm();
    expect(form.get('grant_type')).toBe(TOKEN_EXCHANGE_GRANT);
    expect(form.get('subject_token')).toBe('shpat_legacy');
    expect(form.get('subject_token_type')).toBe(OFFLINE_TOKEN_TYPE);
    expect(form.get('requested_token_type')).toBe(OFFLINE_TOKEN_TYPE);
    expect(form.get('expiring')).toBe('1');
    expect(storedTokens().refresh_token).toBe('shprt_next');
  });

  it('reports a dead refresh token as revoked and leaves the stored tokens alone', async() => {
    seedShop({
      accessToken: 'shpat_old',
      refreshToken: 'shprt_dead',
      accessTokenExpiresAt: new Date(NOW - MINUTE_MS),
    });
    shopifyAnswers({ error: 'invalid_request' }, 401);

    await expect(service.getValidAccessToken(SHOP)).rejects.toBeInstanceOf(ShopTokenRevokedError);
    expect(storedTokens().refresh_token).toBe('shprt_dead');
  });

  it('fails loudly for a shop that has no row', async() => {
    await expect(service.getValidAccessToken('missing.myshopify.com')).rejects.toThrow(/missing\.myshopify\.com/);
    expect(mockFetch).not.toHaveBeenCalled();
  });
});

describe('storeTokenSet', () => {
  it('clears an old refresh token when a re-install hands back a non-expiring token', async() => {
    seedShop({
      accessToken: 'shpat_old',
      refreshToken: 'shprt_retired',
      accessTokenExpiresAt: new Date(NOW + 30 * MINUTE_MS),
    });

    await service.storeTokenSet(SHOP, {
      accessToken: 'shpat_reinstall',
      refreshToken: null,
      accessTokenExpiresAt: null,
      refreshTokenExpiresAt: null,
    });

    const stored = storedTokens();
    expect(stored.access_token).toBe('shpat_reinstall');
    expect(stored.refresh_token).toBeNull();
    expect(stored.access_token_expires_at).toBeNull();
  });
});
