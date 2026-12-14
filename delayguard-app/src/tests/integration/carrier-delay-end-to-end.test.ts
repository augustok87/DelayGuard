/**
 * Pro's promise end to end: a carrier-reported delay becomes an alert and a
 * customer email (v1.106).
 *
 * Only the edges are faked — EasyPost's HTTP answer (the documented tracker
 * JSON) and SendGrid's send. Everything between runs for real against
 * pg-mem with the production schema: the plan gate (billing says Pro or
 * Free), the tracker budget's SQL, EasyPost parsing, the delay rules, the
 * delay_alerts insert, the notification sweep's selection and the
 * notification processor's claim-then-send.
 *
 * The live half was proven in production on 2026-12-13: dev order #1003 got
 * a real EasyPost tracker and 11 real DHL events. A real parcel cannot be
 * made late on demand, so this covers the "late" decision.
 */
jest.mock('pg', () => require('../helpers/pg-mem-schema').createMemPg());

import { Job } from 'bullmq';
import { applyProductionSchema, execSql, selectRows } from '../helpers/pg-mem-schema';

// EasyPost: axios.create() returns a client whose POST /trackers answers with
// whatever the test sets; GET (ping) is unused here.
const easyPostPost = jest.fn();
jest.mock('axios', () => {
  const actual = jest.requireActual('axios');
  return {
    ...actual,
    __esModule: true,
    default: { ...actual, create: () => ({ post: easyPostPost, get: jest.fn() }), isAxiosError: actual.isAxiosError },
    create: () => ({ post: easyPostPost, get: jest.fn() }),
  };
});

// SendGrid
const sgSend = jest.fn().mockResolvedValue([{ statusCode: 202, headers: { 'x-message-id': 'msg-1' } }]);
jest.mock('@sendgrid/mail', () => ({
  __esModule: true,
  default: { setApiKey: jest.fn(), send: (...a: unknown[]) => sgSend(...a) },
}));

// Plan: the test decides Pro or Free.
const getCurrentPlan = jest.fn();
jest.mock('../../services/billing-service', () => ({
  billingService: {
    getCurrentPlan: (...a: unknown[]) => getCurrentPlan(...a),
    isSmsAllowed: () => false,
    meetsPlan: () => false,
  },
}));

jest.mock('../../services/priority-score-service');
jest.mock('../../queue/setup', () => ({
  addNotificationJob: jest.fn().mockRejectedValue(new Error('Notification queue not initialized')),
  notificationQueue: null,
}));
jest.mock('../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
  logInfo: jest.fn(),
  logError: jest.fn(),
  logWarn: jest.fn(),
}));

// Same two pg-mem gaps as notification-sweep-recipient.test.ts: the
// notification sweep's LATERAL tracking join (never filters rows) and every
// NOW() - INTERVAL cutoff, replaced by the same cutoff as a literal.
jest.mock('../../database/connection', () => {
  const actual = jest.requireActual('../../database/connection');
  const adapt = (text: string): string =>
    text
      .replace(
        /LEFT JOIN LATERAL \([\s\S]*?\) f ON TRUE/,
        'LEFT JOIN (SELECT NULL AS tracking_number, NULL AS tracking_url) f ON TRUE',
      )
      .replace(/NOW\(\) - INTERVAL '(\d+) days'/g, (_m, days: string) =>
        `'${new Date(Date.now() - Number(days) * 24 * 60 * 60 * 1000).toISOString()}'`);
  return { ...actual, query: (text: string, params?: unknown[]) => actual.query(adapt(text), params) };
});

import { processDelayCheck } from '../../queue/processors/delay-check';
import { processNotificationSweep } from '../../queue/sweeps/notification-sweep';
import { processDelayCheckSweep } from '../../queue/sweeps/delay-check-sweep';
import { resetCarrierAccessCache } from '../../services/carrier-access';

const SHOP = 'delayguard-dev.myshopify.com';
const DAY_MS = 24 * 60 * 60 * 1000;
const iso = (offsetDays: number): string => new Date(Date.now() + offsetDays * DAY_MS).toISOString();

/** EasyPost's tracker object, trimmed to the fields the app reads. */
function easyPostTracker(over: Record<string, unknown>): { data: Record<string, unknown> } {
  return {
    data: {
      id: 'trk_test',
      tracking_code: '6707730024',
      carrier: 'DHLExpress',
      status: 'in_transit',
      status_detail: 'arrived_at_facility',
      est_delivery_date: iso(2),
      public_url: 'https://track.easypost.com/djE6dHJrX3Rlc3Q',
      tracking_details: [
        { datetime: iso(-2), status: 'in_transit', message: 'Arrived at DHL facility', tracking_location: { city: 'Buenos Aires' } },
      ],
      ...over,
    },
  };
}

function runDelayCheck(): Promise<void> {
  const data = { orderId: 36, trackingNumber: '6707730024', carrierCode: 'DHL Express', shopDomain: SHOP };
  return processDelayCheck({ data } as unknown as Job<typeof data>);
}

beforeAll(async() => {
  await applyProductionSchema();
  process.env.EASYPOST_API_KEY = 'EZTKtest';
  process.env.SENDGRID_API_KEY = 'SG.test';
  process.env.SENDGRID_FROM_EMAIL = 'alerts@delayguardapp.com';
  process.env.SENDGRID_DELAY_TEMPLATE_ID = 'd-test';
  process.env.TWILIO_ACCOUNT_SID = 'ACtest';
  process.env.TWILIO_AUTH_TOKEN = 'test';
  process.env.TWILIO_PHONE_NUMBER = '+15550000000';
});

beforeEach(() => {
  jest.clearAllMocks();
  resetCarrierAccessCache();
  for (const t of ['delay_alerts', 'tracking_events', 'easypost_trackers', 'fulfillments', 'orders', 'app_settings', 'shops']) {
    execSql(`DELETE FROM ${t}`);
  }
  execSql(`INSERT INTO shops (id, shop_domain, access_token, scope, merchant_email, merchant_name)
           VALUES (1, '${SHOP}', 'tok', ARRAY['read_orders'], 'merchant@example.com', 'Dev Store')`);
  execSql(`INSERT INTO app_settings (shop_id, email_enabled, sms_enabled) VALUES (1, TRUE, FALSE)`);
  execSql(`INSERT INTO orders (id, shop_id, shopify_order_id, order_number, customer_name, customer_email, status, created_at)
           VALUES (36, 1, '1003', '#1003', 'Ada Lovelace', 'ada@example.com', 'fulfilled', '${iso(-3)}')`);
  execSql(`INSERT INTO fulfillments (id, order_id, shopify_fulfillment_id, tracking_number, carrier_code, tracking_url, status)
           VALUES (10, 36, '5550001', '6707730024', 'DHL Express', 'https://www.dhl.com/track?AWB=6707730024', 'success')`);
});

const alerts = (): Array<{ id: number; delay_reason: string; email_sent: boolean }> =>
  selectRows('SELECT id, delay_reason, email_sent FROM delay_alerts WHERE order_id = 36');

describe('Pro: a carrier-reported delay reaches the customer', () => {
  it('creates a carrier delay alert from EasyPost\'s weather_delay, then emails the customer', async() => {
    getCurrentPlan.mockResolvedValue('pro');
    easyPostPost.mockResolvedValue(easyPostTracker({ status_detail: 'weather_delay' }));

    await runDelayCheck();

    // The real tracker budget recorded the paid tracker for this shop.
    expect(selectRows('SELECT shop_domain FROM easypost_trackers')).toEqual([{ shop_domain: SHOP }]);
    expect(easyPostPost).toHaveBeenCalledWith('/trackers', {
      tracker: { tracking_code: '6707730024', carrier: 'DHLExpress' },
    });
    const [alert] = alerts();
    expect(alert).toBeDefined();
    expect(alert.delay_reason).not.toBe('WAREHOUSE_DELAY');
    expect(alert.email_sent).toBe(false);

    await processNotificationSweep();

    expect(sgSend).toHaveBeenCalledTimes(1);
    const msg = sgSend.mock.calls[0][0] as { to: string; templateId?: string };
    expect(msg.to).toBe('ada@example.com');
    expect(msg.templateId).toBe('d-test');
    expect(alerts()[0].email_sent).toBe(true);
  });

  it('does not alert on a parcel the carrier says is on time', async() => {
    getCurrentPlan.mockResolvedValue('pro');
    easyPostPost.mockResolvedValue(easyPostTracker({}));

    await runDelayCheck();

    expect(easyPostPost).toHaveBeenCalledTimes(1);
    expect(alerts()).toEqual([]);
  });
});

describe('the cron path', () => {
  it('the delay-check sweep picks the tracked Pro order and the notification sweep emails the customer', async() => {
    getCurrentPlan.mockResolvedValue('pro');
    easyPostPost.mockResolvedValue(easyPostTracker({ status_detail: 'weather_delay' }));

    await processDelayCheckSweep();
    await processNotificationSweep();

    expect(easyPostPost).toHaveBeenCalled();
    expect(alerts().some(a => a.delay_reason !== 'WAREHOUSE_DELAY' && a.email_sent)).toBe(true);
    expect(sgSend.mock.calls.map(c => (c[0] as { to: string }).to)).toContain('ada@example.com');
  });
});

describe('the sweep re-alerts weekly, not every ten minutes', () => {
  const seedAlert = (daysAgo: number): void =>
    execSql(`INSERT INTO delay_alerts (order_id, delay_days, delay_reason, created_at, email_sent, sms_sent)
             VALUES (36, 1, 'EVENT_DELAY', '${iso(-daysAgo)}', TRUE, FALSE)`);

  beforeEach(() => {
    getCurrentPlan.mockResolvedValue('pro');
    easyPostPost.mockResolvedValue(easyPostTracker({ status_detail: 'weather_delay' }));
  });

  it('skips an order alerted in the last seven days', async() => {
    seedAlert(2);

    await processDelayCheckSweep();

    expect(easyPostPost).not.toHaveBeenCalled();
    expect(alerts()).toHaveLength(1);
  });

  it('checks again, and re-alerts, an order last alerted over seven days ago', async() => {
    seedAlert(8);

    await processDelayCheckSweep();

    expect(easyPostPost).toHaveBeenCalled();
    expect(alerts()).toHaveLength(2);
  });
});

describe('Free: no carrier tracking, so no EasyPost spend', () => {
  it('never calls EasyPost and records no tracker', async() => {
    getCurrentPlan.mockResolvedValue('free');
    easyPostPost.mockResolvedValue(easyPostTracker({ status_detail: 'weather_delay' }));

    await runDelayCheck();

    expect(easyPostPost).not.toHaveBeenCalled();
    expect(selectRows('SELECT * FROM easypost_trackers')).toEqual([]);
    expect(alerts().filter(a => a.delay_reason !== 'WAREHOUSE_DELAY')).toEqual([]);
  });
});
