/**
 * Daily token keep-alive sweep (v1.92).
 *
 * The swap from a legacy non-expiring token happens only when something asks
 * for a token. A shop with no orders and no SMS settings never asks, so it
 * would still hold a legacy token when "Admin API token expiry" is turned on,
 * which blocks it for good. And an expiring pair dies after 90 idle days, when
 * the refresh token itself expires. One daily call per installed shop fixes
 * both: it migrates legacy shops and rotates every refresh token.
 *
 * pg-mem with the production schema and the real AccessTokenService; only
 * Shopify's HTTP answers are faked.
 */
jest.mock('pg', () => require('../helpers/pg-mem-schema').createMemPg());

import { applyProductionSchema, selectRows, execSql } from '../helpers/pg-mem-schema';
import { AccessTokenService } from '../../services/access-token-service';
import { processTokenKeepAliveSweep } from '../../queue/sweeps/token-keepalive-sweep';

jest.mock('../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
  logInfo: jest.fn(),
  logError: jest.fn(),
  logWarn: jest.fn(),
}));

const NOW = new Date('2026-12-12T12:00:00Z').getTime();
const HOUR_MS = 60 * 60 * 1000;

beforeAll(applyProductionSchema);

let mockFetch: jest.Mock;
let service: AccessTokenService;
let nextId = 1;

beforeEach(() => {
  execSql(`DELETE FROM shops`);
  mockFetch = jest.fn();
  global.fetch = mockFetch as unknown as typeof fetch;
  service = new AccessTokenService(() => NOW);
});

function seedShop(shop: string, opts: {
  accessToken: string;
  refreshToken?: string;
  accessTokenExpiresAt?: Date;
  uninstalled?: boolean;
}): void {
  const refresh = opts.refreshToken ? `'${opts.refreshToken}'` : 'NULL';
  const expiresAt = opts.accessTokenExpiresAt
    ? `'${opts.accessTokenExpiresAt.toISOString()}'`
    : 'NULL';
  const uninstalledAt = opts.uninstalled ? `'${new Date(NOW - 24 * HOUR_MS).toISOString()}'` : 'NULL';
  execSql(`INSERT INTO shops (id, shop_domain, access_token, scope, refresh_token, access_token_expires_at, uninstalled_at)
           VALUES (${nextId++}, '${shop}', '${opts.accessToken}', ARRAY['read_orders'], ${refresh}, ${expiresAt}, ${uninstalledAt})`);
}

function refreshTokenOf(shop: string): string | null {
  return selectRows<{ refresh_token: string | null }>(
    `SELECT refresh_token FROM shops WHERE shop_domain = '${shop}'`,
  )[0].refresh_token;
}

/** Shopify answers per shop, keyed by the host the token request went to. */
function shopifyAnswersBy(answers: Record<string, { status: number; body?: Record<string, unknown> }>): void {
  mockFetch.mockImplementation(async(url: string) => {
    const host = new URL(url).host;
    const answer = answers[host] ?? { status: 500 };
    return {
      ok: answer.status >= 200 && answer.status < 300,
      status: answer.status,
      statusText: String(answer.status),
      json: async() => answer.body ?? {},
    };
  });
}

function pair(tag: string): Record<string, unknown> {
  return {
    access_token: `shpat_${tag}`,
    expires_in: 3600,
    refresh_token: `shprt_${tag}`,
    refresh_token_expires_in: 7776000,
  };
}

describe('processTokenKeepAliveSweep', () => {
  it('swaps a legacy shop that has never asked for a token', async() => {
    seedShop('idle.myshopify.com', { accessToken: 'shpat_legacy' });
    shopifyAnswersBy({ 'idle.myshopify.com': { status: 200, body: pair('idle') } });

    const stats = await processTokenKeepAliveSweep(service);

    expect(refreshTokenOf('idle.myshopify.com')).toBe('shprt_idle');
    expect(stats).toMatchObject({ shopsChecked: 1, migrated: 1, errors: 0 });
  });

  it('rotates the refresh token of a migrated shop whose access token has lapsed', async() => {
    seedShop('quiet.myshopify.com', {
      accessToken: 'shpat_old',
      refreshToken: 'shprt_old',
      accessTokenExpiresAt: new Date(NOW - 20 * HOUR_MS),
    });
    shopifyAnswersBy({ 'quiet.myshopify.com': { status: 200, body: pair('rotated') } });

    const stats = await processTokenKeepAliveSweep(service);

    expect(refreshTokenOf('quiet.myshopify.com')).toBe('shprt_rotated');
    expect(stats).toMatchObject({ shopsChecked: 1, migrated: 0, errors: 0 });
  });

  it('leaves uninstalled shops alone', async() => {
    seedShop('gone.myshopify.com', { accessToken: 'shpat_dead', uninstalled: true });

    const stats = await processTokenKeepAliveSweep(service);

    expect(mockFetch).not.toHaveBeenCalled();
    expect(stats.shopsChecked).toBe(0);
  });

  it('keeps going past a failing shop and counts a revoked one separately', async() => {
    seedShop('revoked.myshopify.com', { accessToken: 'shpat_a' });
    seedShop('flaky.myshopify.com', { accessToken: 'shpat_b' });
    seedShop('fine.myshopify.com', { accessToken: 'shpat_c' });
    shopifyAnswersBy({
      'revoked.myshopify.com': { status: 401 },
      'flaky.myshopify.com': { status: 503 },
      'fine.myshopify.com': { status: 200, body: pair('fine') },
    });

    const stats = await processTokenKeepAliveSweep(service);

    expect(refreshTokenOf('fine.myshopify.com')).toBe('shprt_fine');
    expect(stats).toMatchObject({ shopsChecked: 3, migrated: 1, errors: 2, revoked: 1 });
  });

  it('serves legacy shops first, so a cut-short run still migrates them', async() => {
    seedShop('migrated.myshopify.com', {
      accessToken: 'shpat_m',
      refreshToken: 'shprt_m',
      accessTokenExpiresAt: new Date(NOW - HOUR_MS),
    });
    seedShop('legacy.myshopify.com', { accessToken: 'shpat_l' });
    shopifyAnswersBy({
      'migrated.myshopify.com': { status: 200, body: pair('m2') },
      'legacy.myshopify.com': { status: 200, body: pair('l2') },
    });

    await processTokenKeepAliveSweep(service);

    expect(new URL(mockFetch.mock.calls[0][0]).host).toBe('legacy.myshopify.com');
  });
});
