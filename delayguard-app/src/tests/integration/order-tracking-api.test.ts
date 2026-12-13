/**
 * The Orders screen shows each parcel's carrier tracking (v1.104).
 *
 * Carrier tracking is what Pro sells, and after v1.103 it reaches the
 * database — but /api/orders returned only Shopify's fulfillment status, so
 * a delivered parcel sat under "Shipped" and "View Details" was a placeholder
 * toast. These pin what the merchant API returns: tracking fields on the
 * order list, and one order's carrier events, scoped to the shop that owns it.
 *
 * pg-mem with the production schema, because the claims are about rows.
 */
jest.mock('pg', () => require('../helpers/pg-mem-schema').createMemPg());

import { applyProductionSchema, execSql } from '../helpers/pg-mem-schema';
import { MerchantApiService } from '../../services/merchant-api-service';

jest.mock('../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
  logInfo: jest.fn(),
  logError: jest.fn(),
  logWarn: jest.fn(),
}));

const DEV = 'delayguard-dev.myshopify.com';
const OTHER = 'other.myshopify.com';
const api = new MerchantApiService();

beforeAll(applyProductionSchema);
beforeEach(() => {
  execSql('DELETE FROM tracking_events');
  execSql('DELETE FROM fulfillments');
  execSql('DELETE FROM orders');
  execSql('DELETE FROM shops');
  execSql(`INSERT INTO shops (id, shop_domain, access_token, scope) VALUES
           (1, '${DEV}', 'tok', ARRAY['read_orders']),
           (2, '${OTHER}', 'tok', ARRAY['read_orders'])`);
  execSql(`INSERT INTO orders (id, shop_id, shopify_order_id, order_number, customer_name, status, tracking_status, created_at) VALUES
           (36, 1, '1003', '#1003', 'Tester', 'fulfilled', 'DELIVERED', '2026-12-12T17:25:00Z'),
           (37, 1, '1004', '#1004', 'Tester', 'unfulfilled', NULL, '2026-12-12T18:00:00Z'),
           (90, 2, '9001', '#9001', 'Someone', 'fulfilled', 'IN_TRANSIT', '2026-12-12T18:00:00Z')`);
  execSql(`INSERT INTO fulfillments (id, order_id, shopify_fulfillment_id, tracking_number, carrier_code, tracking_url, status) VALUES
           (10, 36, '5550001', '6707730024', 'DHL Express', 'https://www.dhl.com/track?AWB=6707730024', 'success')`);
  execSql(`INSERT INTO tracking_events (order_id, timestamp, status, description, location, carrier_status) VALUES
           (36, '2026-11-17T09:00:33Z', 'IN_TRANSIT', 'Arrived at DHL Sort Facility BUENOS AIRES-ARG', 'Buenos Aires-Arg', 'DHL Express'),
           (36, '2026-11-18T19:57:11Z', 'DELIVERED', 'Delivered', 'Capital Federal-Arg', 'DHL Express'),
           (90, '2026-11-18T10:00:00Z', 'IN_TRANSIT', 'Other shop event', NULL, 'UPS')`);
});

describe('getOrders tracking fields', () => {
  it('returns the tracking status, number, carrier and link of the latest tracked fulfillment', async() => {
    const rows = await api.getOrders(DEV, 50);
    const delivered = rows.find(r => String(r.id) === '36');

    expect(delivered).toEqual(expect.objectContaining({
      tracking_status: 'DELIVERED',
      tracking_number: '6707730024',
      carrier_code: 'DHL Express',
      tracking_url: 'https://www.dhl.com/track?AWB=6707730024',
    }));
  });

  // Passes in both states for row count; pins that untracked orders still list.
  it('still lists an order with no fulfillment, with empty tracking', async() => {
    const rows = await api.getOrders(DEV, 50);
    const unshipped = rows.find(r => String(r.id) === '37');

    expect(unshipped).toBeDefined();
    expect(unshipped?.tracking_number ?? null).toBeNull();
    expect(rows).toHaveLength(2);
  });
});

describe('getOrderTracking', () => {
  it('returns the order\'s tracking and its events, newest first', async() => {
    const tracking = await api.getOrderTracking(DEV, '36');

    expect(tracking).toEqual(expect.objectContaining({
      orderNumber: '#1003',
      trackingStatus: 'DELIVERED',
      trackingNumber: '6707730024',
      carrier: 'DHL Express',
      trackingUrl: 'https://www.dhl.com/track?AWB=6707730024',
    }));
    expect(tracking?.events.map((e: { description: string }) => e.description)).toEqual([
      'Delivered',
      'Arrived at DHL Sort Facility BUENOS AIRES-ARG',
    ]);
    expect(tracking?.events[0]).toEqual(expect.objectContaining({
      status: 'DELIVERED',
      location: 'Capital Federal-Arg',
    }));
  });

  it('returns null for another shop\'s order', async() => {
    await expect(api.getOrderTracking(DEV, '90')).resolves.toBeNull();
  });

  it('returns null for an order that does not exist', async() => {
    await expect(api.getOrderTracking(DEV, '999')).resolves.toBeNull();
  });

  it('returns empty tracking for an order that has none', async() => {
    const tracking = await api.getOrderTracking(DEV, '37');

    expect(tracking).toEqual(expect.objectContaining({
      trackingNumber: null,
      carrier: null,
      trackingUrl: null,
      events: [],
    }));
  });
});
