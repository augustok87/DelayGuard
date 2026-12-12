/**
 * orders/updated must fetch line items with a CURRENT access token.
 *
 * Offline tokens now expire after an hour (Shopify deadline 2027-01-01), so
 * the token stored on the shops row may be dead by the time a webhook lands.
 * The line-items fetch has to ask AccessTokenService for a valid token, and a
 * token failure must not fail the webhook: the order row is the part Shopify
 * must not have to retry.
 */
jest.mock('pg', () => require('../helpers/pg-mem-schema').createMemPg());

import crypto from 'crypto';
import Koa from 'koa';
import Router from 'koa-router';
import bodyParser from 'koa-bodyparser';
import request from 'supertest';

import { applyProductionSchema, selectRows, execSql } from '../helpers/pg-mem-schema';

jest.mock('../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
  logInfo: jest.fn(),
  logError: jest.fn(),
  logWarn: jest.fn(),
}));
jest.mock('../../queue/setup', () => ({
  addDelayCheckJob: jest.fn(),
  addCustomerSyncJob: jest.fn(),
}));
jest.mock('../../services/shopify-service', () => ({
  saveOrderLineItems: jest.fn(),
}));
jest.mock('../../services/access-token-service', () => ({
  accessTokenService: { getValidAccessToken: jest.fn() },
}));

import { webhookRoutes } from '../../routes/webhooks';
import { saveOrderLineItems } from '../../services/shopify-service';
import { accessTokenService } from '../../services/access-token-service';

const WEBHOOK_SECRET = 'test-secret';
const SHOP = 'delayguard-dev.myshopify.com';

const mockSaveOrderLineItems = saveOrderLineItems as jest.MockedFunction<typeof saveOrderLineItems>;
const mockGetValidAccessToken = accessTokenService.getValidAccessToken as jest.MockedFunction<
  typeof accessTokenService.getValidAccessToken
>;

function buildApp(): Koa {
  const app = new Koa();
  app.use(async(ctx, next) => {
    if (ctx.request.body) {
      ctx.request.rawBody = JSON.stringify(ctx.request.body);
    }
    await next();
  });
  app.use(bodyParser());
  const root = new Router();
  root.use('/webhooks', webhookRoutes.routes(), webhookRoutes.allowedMethods());
  app.use(root.routes());
  return app;
}

const orderPayload = {
  id: 2001,
  name: '#2001',
  customer: { id: 7001, first_name: 'Ada', last_name: 'Lovelace', email: 'ada@example.com' },
  fulfillment_status: null,
  total_price: '10.00',
  fulfillments: [],
};

function postOrderUpdated(): request.Test {
  const body = JSON.stringify(orderPayload);
  return request(buildApp().callback())
    .post('/webhooks/orders/updated')
    .set('X-Shopify-Hmac-Sha256', crypto.createHmac('sha256', WEBHOOK_SECRET).update(body, 'utf8').digest('base64'))
    .set('X-Shopify-Shop-Domain', SHOP)
    .set('Content-Type', 'application/json')
    .send(orderPayload);
}

beforeAll(applyProductionSchema);

beforeEach(() => {
  process.env.SHOPIFY_API_SECRET = WEBHOOK_SECRET;
  jest.clearAllMocks();
  execSql('DELETE FROM orders');
  execSql('DELETE FROM shops');
  execSql(`INSERT INTO shops (id, shop_domain, access_token, scope)
           VALUES (1, '${SHOP}', 'shpat_stored_and_expired', ARRAY['read_orders'])`);
});

it('fetches line items with the token service\'s current token, not the stored column', async() => {
  mockGetValidAccessToken.mockResolvedValue('shpat_current');

  await postOrderUpdated().expect(200);

  expect(mockGetValidAccessToken).toHaveBeenCalledWith(SHOP);
  expect(mockSaveOrderLineItems).toHaveBeenCalledWith(
    expect.any(Number),
    SHOP,
    'shpat_current',
    '2001',
  );
});

it('still saves the order and answers 200 when no current token can be had', async() => {
  mockGetValidAccessToken.mockRejectedValue(new Error('refresh refused'));

  await postOrderUpdated().expect(200);

  expect(mockSaveOrderLineItems).not.toHaveBeenCalled();
  expect(selectRows(`SELECT id FROM orders WHERE shopify_order_id = '2001'`)).toHaveLength(1);
});
