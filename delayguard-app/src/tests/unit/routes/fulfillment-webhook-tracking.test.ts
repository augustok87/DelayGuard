/**
 * Fulfillment webhooks must read the tracking fields Shopify actually sends
 * (v1.103).
 *
 * Shopify's fulfillments/update and orders/updated payloads carry tracking
 * as top-level `tracking_number` / `tracking_numbers`, `tracking_company` and
 * `tracking_url` / `tracking_urls` (shopify.dev, REST Fulfillment resource,
 * read 2026-12-13). `tracking_info { number, company, url }` exists only in
 * requests TO Shopify. The handler read `tracking_info` alone, so no real
 * fulfillment ever stored a tracking number or reached EasyPost: production
 * had 0 trackers, and dev order #1003, given DHL Express 6707730024 on
 * 2026-12-13, stored NULL tracking after a 200 webhook.
 *
 * Once tracking is read, the handler goes on to enqueue a BullMQ delay-check
 * job — and BullMQ does not run on Vercel, so that call throws. The
 * DB-driven delay-check sweep covers the order every ten minutes anyway; the
 * webhook must still answer 200, or Shopify retries and eventually drops the
 * subscription.
 */
import crypto from 'crypto';
import Koa from 'koa';
import bodyParser from 'koa-bodyparser';
import request from 'supertest';

const queryMock = jest.fn().mockResolvedValue([]);
jest.mock('../../../database/connection', () => ({
  query: (...args: unknown[]) => queryMock(...args),
}));
jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../../queue/setup', () => ({
  addDelayCheckJob: jest.fn().mockRejectedValue(new Error('Delay check queue not initialized')),
  addCustomerSyncJob: jest.fn().mockRejectedValue(new Error('Customer sync queue not initialized')),
}));
jest.mock('../../../services/order-upsert-service', () => ({
  OrderUpsertService: jest.fn().mockImplementation(() => ({
    findOrderId: jest.fn().mockResolvedValue('36'),
  })),
}));
const ingestTracking = jest.fn().mockResolvedValue(undefined);
const ingestShopifyStatus = jest.fn().mockResolvedValue(undefined);
jest.mock('../../../services/tracking-ingest-service', () => ({
  TrackingIngestService: jest.fn().mockImplementation(() => ({ ingestTracking, ingestShopifyStatus })),
}));

import { webhookRoutes } from '../../../routes/webhooks';

const SECRET = 'test-secret';
const SHOP = 'delayguard-dev.myshopify.com';

function app(): ReturnType<Koa['callback']> {
  const k = new Koa();
  k.use(bodyParser());
  k.use(webhookRoutes.routes());
  return k.callback();
}

function post(path: string, body: unknown): request.Test {
  const raw = JSON.stringify(body);
  const hmac = crypto.createHmac('sha256', SECRET).update(raw, 'utf8').digest('base64');
  return request(app())
    .post(path)
    .set('Content-Type', 'application/json')
    .set('X-Shopify-Hmac-Sha256', hmac)
    .set('X-Shopify-Shop-Domain', SHOP)
    .send(raw);
}

/** Shopify's fulfillments/update body, as the REST Fulfillment resource documents it. */
const shopifyFulfillment = {
  id: 5550001,
  order_id: 19073707573308,
  status: 'success',
  shipment_status: null,
  tracking_company: 'DHL Express',
  tracking_number: '6707730024',
  tracking_numbers: ['6707730024'],
  tracking_url: 'https://www.dhl.com/en/express/tracking.html?AWB=6707730024',
  tracking_urls: ['https://www.dhl.com/en/express/tracking.html?AWB=6707730024'],
};

const upsertParams = (): unknown[] | undefined => {
  const call = queryMock.mock.calls.find(([sql]) => /INSERT INTO fulfillments/.test(String(sql)));
  return call?.[1] as unknown[] | undefined;
};

beforeAll(() => {
  process.env.SHOPIFY_API_SECRET = SECRET;
});
beforeEach(() => {
  jest.clearAllMocks();
  queryMock.mockResolvedValue([]);
});

describe('fulfillments/updated with Shopify\'s real payload', () => {
  it('stores the tracking number, carrier and link', async() => {
    await post('/fulfillments/updated', shopifyFulfillment).expect(200);

    expect(upsertParams()).toEqual([
      36,
      '5550001',
      '6707730024',
      'DHL Express',
      'https://www.dhl.com/en/express/tracking.html?AWB=6707730024',
      'success',
    ]);
  });

  it('hands the tracking number and carrier to the carrier ingest, for the shop', async() => {
    await post('/fulfillments/updated', shopifyFulfillment).expect(200);

    expect(ingestTracking).toHaveBeenCalledWith(36, '6707730024', 'DHL Express', SHOP);
  });

  it('falls back to the first of tracking_numbers / tracking_urls', async() => {
    const arraysOnly: Record<string, unknown> = { ...shopifyFulfillment };
    delete arraysOnly.tracking_number;
    delete arraysOnly.tracking_url;

    await post('/fulfillments/updated', arraysOnly).expect(200);

    expect(upsertParams()?.slice(2, 5)).toEqual([
      '6707730024',
      'DHL Express',
      'https://www.dhl.com/en/express/tracking.html?AWB=6707730024',
    ]);
  });

  it('answers 200 although the BullMQ delay-check queue does not exist on Vercel', async() => {
    const res = await post('/fulfillments/updated', shopifyFulfillment);

    expect(res.status).toBe(200);
  });

  // Passes in both states: a fulfillment with no tracking stores NULLs and
  // never calls the carrier.
  it('stores no tracking and calls no carrier when Shopify sends none', async() => {
    await post('/fulfillments/updated', { id: 5550002, order_id: 1, status: 'success' }).expect(200);

    expect(upsertParams()?.slice(2, 5)).toEqual([undefined, undefined, undefined]);
    expect(ingestTracking).not.toHaveBeenCalled();
  });
});
