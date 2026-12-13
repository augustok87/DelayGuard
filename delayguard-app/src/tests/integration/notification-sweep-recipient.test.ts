/**
 * The notification sweep must pick an alert when ITS recipient can be
 * reached (v1.101).
 *
 * Warehouse delays email the merchant; carrier and transit delays email the
 * customer. The sweep's selection required `o.customer_email IS NOT NULL` for
 * every alert, so a warehouse alert on an order with no customer email was
 * never picked and the merchant was never told. Production, 2026-12-13: dev
 * order #1003 (no customer email) got a WAREHOUSE_DELAY alert at 19:32 UTC
 * and was still unsent an hour and six sweeps later, while every earlier
 * warehouse alert went out only because its order happened to carry a
 * customer email.
 *
 * pg-mem with the production schema, because the claim is about which rows
 * the SELECT returns.
 */
jest.mock('pg', () => require('../helpers/pg-mem-schema').createMemPg());

import { applyProductionSchema, execSql } from '../helpers/pg-mem-schema';
import { processNotificationSweep } from '../../queue/sweeps/notification-sweep';
import { processNotification } from '../../queue/processors/notification';

// Two fidelity gaps, deliberate and narrow. pg-mem cannot resolve the outer
// alias inside `LEFT JOIN LATERAL`, which the sweep uses only to fetch the
// latest tracking number; that join never filters rows, so it is swapped for
// an always-empty join. pg-mem also cannot compare `NOW() - INTERVAL` with a
// TIMESTAMP column, so the seven-day cutoff is passed as the equivalent
// literal. Every predicate that decides WHICH alerts are picked still runs on
// the real engine.
jest.mock('../../database/connection', () => {
  const actual = jest.requireActual('../../database/connection');
  const cutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const withoutLateral = (text: string): string =>
    text
      .replace(
        /LEFT JOIN LATERAL \([\s\S]*?\) f ON TRUE/,
        'LEFT JOIN (SELECT NULL AS tracking_number, NULL AS tracking_url) f ON TRUE',
      )
      .replace("NOW() - INTERVAL '7 days'", `'${cutoff}'`);
  return {
    ...actual,
    query: (text: string, params?: unknown[]) => actual.query(withoutLateral(text), params),
  };
});
jest.mock('../../queue/processors/notification', () => ({
  processNotification: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../queue/setup', () => ({ notificationQueue: null }));
jest.mock('../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
  logInfo: jest.fn(),
  logError: jest.fn(),
  logWarn: jest.fn(),
}));

const recent = new Date(Date.now() - 60 * 60 * 1000).toISOString();

function seed(opts: {
  reason: string;
  customerEmail: string | null;
  merchantEmail: string | null;
}): void {
  const q = (v: string | null): string => (v === null ? 'NULL' : `'${v}'`);
  execSql(`INSERT INTO shops (id, shop_domain, access_token, scope, merchant_email, merchant_name)
           VALUES (1, 'delayguard-dev.myshopify.com', 'tok', ARRAY['read_orders'], ${q(opts.merchantEmail)}, 'Dev Store')`);
  execSql(`INSERT INTO app_settings (shop_id, email_enabled, sms_enabled) VALUES (1, TRUE, FALSE)`);
  execSql(`INSERT INTO orders (id, shop_id, shopify_order_id, order_number, customer_name, customer_email, status, created_at)
           VALUES (36, 1, '1003', '#1003', 'Tester', ${q(opts.customerEmail)}, 'unfulfilled', '${recent}')`);
  execSql(`INSERT INTO delay_alerts (id, order_id, delay_days, delay_reason, created_at, email_sent, sms_sent)
           VALUES (15, 36, 1, '${opts.reason}', '${recent}', FALSE, FALSE)`);
}

beforeAll(applyProductionSchema);
beforeEach(() => {
  jest.clearAllMocks();
  execSql('DELETE FROM delay_alerts');
  execSql('DELETE FROM orders');
  execSql('DELETE FROM app_settings');
  execSql('DELETE FROM shops');
});

function sentTo(): Array<{ merchantEmail?: string | null; customerEmail?: string }> {
  return (processNotification as jest.Mock).mock.calls.map(
    ([job]) => job.data as { merchantEmail?: string | null; customerEmail?: string },
  );
}

describe('notification sweep recipient gate', () => {
  it('picks a warehouse alert on an order with no customer email, for the merchant', async() => {
    seed({ reason: 'WAREHOUSE_DELAY', customerEmail: null, merchantEmail: 'merchant@example.com' });

    await processNotificationSweep();

    expect(sentTo()).toEqual([
      expect.objectContaining({ merchantEmail: 'merchant@example.com', customerEmail: undefined }),
    ]);
  });

  it('skips a warehouse alert when the merchant has no email, even if the customer does', async() => {
    // The processor would refuse it on every tick (warehouse never emails the
    // customer), so selecting it would loop forever.
    seed({ reason: 'WAREHOUSE_DELAY', customerEmail: 'ada@example.com', merchantEmail: null });

    await processNotificationSweep();

    expect(processNotification).not.toHaveBeenCalled();
  });

  // Passes in both states: it pins that customer-facing alerts keep their gate.
  it('skips a carrier alert on an order with no customer email', async() => {
    seed({ reason: 'EVENT_DELAY', customerEmail: null, merchantEmail: 'merchant@example.com' });

    await processNotificationSweep();

    expect(processNotification).not.toHaveBeenCalled();
  });

  // Passes in both states: the ordinary customer path still works.
  it('picks a transit alert for the customer', async() => {
    seed({ reason: 'STUCK_IN_TRANSIT', customerEmail: 'ada@example.com', merchantEmail: 'merchant@example.com' });

    await processNotificationSweep();

    expect(sentTo()).toEqual([
      expect.objectContaining({ customerEmail: 'ada@example.com', merchantEmail: undefined }),
    ]);
  });
});
