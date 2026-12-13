/**
 * Daily cap on new EasyPost trackers (v1.94).
 *
 * EasyPost bills each unique tracker ($0.02, $0.03 for USPS) and the wallet
 * auto-refills, so nothing stops spend except us. A repeat create for the same
 * code and carrier within three months returns the original tracker unbilled,
 * so only codes we have not paid for recently count against the cap.
 *
 * pg-mem with the production schema, because the claims are about rows.
 */
jest.mock('pg', () => require('../helpers/pg-mem-schema').createMemPg());

import { applyProductionSchema, execSql, selectRows } from '../helpers/pg-mem-schema';
import { claimTracker } from '../../services/tracker-budget';
import { CarrierService, TrackerBudgetExceededError } from '../../services/carrier-service';

jest.mock('../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
  logInfo: jest.fn(),
  logError: jest.fn(),
  logWarn: jest.fn(),
}));

const NOW = new Date('2026-12-12T15:00:00Z');
const DAY_MS = 24 * 60 * 60 * 1000;

beforeAll(applyProductionSchema);
beforeEach(() => execSql('DELETE FROM easypost_trackers'));

function seedTracker(code: string, carrier: string, createdAt: Date, shop?: string): void {
  const shopSql = shop ? `'${shop}'` : 'NULL';
  execSql(`INSERT INTO easypost_trackers (tracking_number, carrier_code, created_at, shop_domain)
           VALUES ('${code}', '${carrier}', '${createdAt.toISOString()}', ${shopSql})`);
}

describe('claimTracker', () => {
  it('allows new trackers up to the cap, then refuses the next one', async() => {
    const results: boolean[] = [];
    for (let i = 0; i < 4; i++) {
      results.push(await claimTracker(`1Z${i}`, 'ups', { cap: 3, now: NOW }));
    }

    expect(results).toEqual([true, true, true, false]);
    expect(selectRows('SELECT tracking_number FROM easypost_trackers')).toHaveLength(3);
  });

  // Passes against an allow-everything budget too: it pins the other half of
  // the contract, that the cap never blocks a tracker EasyPost will not bill.
  it('always allows a code already paid for, even at the cap (EasyPost does not re-bill it)', async() => {
    seedTracker('1ZPAID', 'ups', new Date(NOW.getTime() - 2 * DAY_MS));
    seedTracker('1ZA', 'ups', NOW);
    seedTracker('1ZB', 'ups', NOW);

    await expect(claimTracker('1ZPAID', 'ups', { cap: 2, now: NOW })).resolves.toBe(true);
  });

  // Also passes against allow-everything: it pins that the cap resets daily.
  it('does not count trackers created before today (UTC)', async() => {
    seedTracker('1ZOLD1', 'ups', new Date('2026-12-11T23:59:00Z'));
    seedTracker('1ZOLD2', 'ups', new Date('2026-12-11T10:00:00Z'));

    await expect(claimTracker('1ZNEW', 'ups', { cap: 2, now: NOW })).resolves.toBe(true);
  });

  it('treats a code last paid for over 85 days ago as new, since EasyPost bills it again', async() => {
    seedTracker('1ZSTALE', 'ups', new Date(NOW.getTime() - 86 * DAY_MS));
    seedTracker('1ZA', 'ups', NOW);

    await expect(claimTracker('1ZSTALE', 'ups', { cap: 1, now: NOW })).resolves.toBe(false);
  });
});

describe('claimTracker per-shop monthly cap (v1.97, Pro includes 500 parcels a month)', () => {
  const SHOP = 'pro-shop.myshopify.com';

  it('refuses a shop past its monthly cap while another shop is unaffected', async() => {
    seedTracker('1ZM1', 'ups', new Date('2026-12-03T10:00:00Z'), SHOP);
    seedTracker('1ZM2', 'ups', new Date('2026-12-05T10:00:00Z'), SHOP);
    const opts = { cap: 100, perShopMonthlyCap: 2, now: NOW };

    await expect(claimTracker('1ZM3', 'ups', { ...opts, shopDomain: SHOP })).resolves.toBe(false);
    await expect(
      claimTracker('1ZOTHER', 'ups', { ...opts, shopDomain: 'other.myshopify.com' }),
    ).resolves.toBe(true);
  });

  it('records which shop paid for a tracker', async() => {
    await claimTracker('1ZREC', 'ups', { now: NOW, shopDomain: SHOP });

    expect(
      selectRows<{ shop_domain: string }>(
        "SELECT shop_domain FROM easypost_trackers WHERE tracking_number = '1ZREC'",
      )[0].shop_domain,
    ).toBe(SHOP);
  });

  // Passes against no per-shop cap too: pins that the cap resets each month.
  it('does not count last month toward this month', async() => {
    seedTracker('1ZNOV1', 'ups', new Date('2026-11-29T10:00:00Z'), SHOP);
    seedTracker('1ZNOV2', 'ups', new Date('2026-11-30T10:00:00Z'), SHOP);

    await expect(
      claimTracker('1ZDEC', 'ups', { cap: 100, perShopMonthlyCap: 2, now: NOW, shopDomain: SHOP }),
    ).resolves.toBe(true);
  });
});

describe('CarrierService with a tracker budget', () => {
  it('makes no EasyPost call once the budget refuses a new tracker', async() => {
    const service = new CarrierService('EZTKtest', async() => false);
    const post = jest.fn();
    (service as unknown as { client: { post: jest.Mock } }).client = { post };

    await expect(service.getTrackingInfo('1ZNEW', 'ups')).rejects.toBeInstanceOf(
      TrackerBudgetExceededError,
    );
    expect(post).not.toHaveBeenCalled();
  });

  it('passes the shop to the budget, so plan and per-shop cap can apply', async() => {
    const claim = jest.fn().mockResolvedValue(false);
    const service = new CarrierService('EZTKtest', claim);

    await expect(service.getTrackingInfo('1ZNEW', 'ups', 'pro-shop.myshopify.com')).rejects.toBeInstanceOf(
      TrackerBudgetExceededError,
    );
    expect(claim).toHaveBeenCalledWith('1ZNEW', 'ups', 'pro-shop.myshopify.com');
  });
});
