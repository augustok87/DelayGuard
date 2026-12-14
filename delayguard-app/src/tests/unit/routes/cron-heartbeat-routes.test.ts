/**
 * Each cron sweep records its success for the watchdog (v1.99), and only its
 * success: a sweep that throws must look stale, not fresh. A heartbeat that
 * fails to write must never fail the sweep itself.
 */
import Koa from 'koa';
import request from 'supertest';

jest.mock('../../../middleware/cron-auth', () => ({
  requireCronSecret: async(_ctx: unknown, next: () => Promise<void>) => next(),
}));
jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../../queue/sweeps/delay-check-sweep', () => ({ processDelayCheckSweep: jest.fn() }));
jest.mock('../../../queue/sweeps/notification-sweep', () => ({ processNotificationSweep: jest.fn() }));
jest.mock('../../../queue/sweeps/customer-sync-drain', () => ({ processCustomerSyncDrain: jest.fn() }));
jest.mock('../../../queue/sweeps/token-keepalive-sweep', () => ({ processTokenKeepAliveSweep: jest.fn() }));
jest.mock('../../../queue/processors/tracking-refresh', () => ({ processTrackingRefresh: jest.fn() }));
jest.mock('../../../services/sweep-watchdog', () => ({
  recordSweepSuccess: jest.fn(),
  processSweepWatchdog: jest.fn(),
}));
jest.mock('../../../services/healthcheck-ping', () => ({ pingHealthcheck: jest.fn() }));

import { processDelayCheckSweep } from '../../../queue/sweeps/delay-check-sweep';
import { processNotificationSweep } from '../../../queue/sweeps/notification-sweep';
import { processCustomerSyncDrain } from '../../../queue/sweeps/customer-sync-drain';
import { processTrackingRefresh } from '../../../queue/processors/tracking-refresh';
import { processSweepWatchdog, recordSweepSuccess } from '../../../services/sweep-watchdog';
import { pingHealthcheck } from '../../../services/healthcheck-ping';
import { queueSweepCronRoutes } from '../../../routes/queue-sweep-cron';
import { trackingRefreshCronRoutes } from '../../../routes/tracking-refresh-cron';

function app(): ReturnType<Koa['callback']> {
  const k = new Koa();
  k.use(queueSweepCronRoutes.routes());
  k.use(trackingRefreshCronRoutes.routes());
  return k.callback();
}

beforeEach(() => {
  jest.clearAllMocks();
  (processDelayCheckSweep as jest.Mock).mockResolvedValue({});
  (processNotificationSweep as jest.Mock).mockResolvedValue({});
  (processCustomerSyncDrain as jest.Mock).mockResolvedValue({});
  (processTrackingRefresh as jest.Mock).mockResolvedValue({});
  (recordSweepSuccess as jest.Mock).mockResolvedValue(undefined);
});

describe('cron heartbeats', () => {
  it.each([
    ['/delay-check', 'delay-check'],
    ['/notification-dispatch', 'notification-dispatch'],
    ['/customer-sync', 'customer-sync'],
    ['/tracking-refresh', 'tracking-refresh'],
  ])('GET %s records a success for %s', async(path, name) => {
    const res = await request(app()).get(path);

    expect(res.status).toBe(200);
    expect(recordSweepSuccess).toHaveBeenCalledWith(name);
  });

  it('records nothing when the sweep throws', async() => {
    (processDelayCheckSweep as jest.Mock).mockRejectedValue(new Error('db down'));

    const res = await request(app()).get('/delay-check');

    expect(res.status).toBe(500);
    expect(recordSweepSuccess).not.toHaveBeenCalled();
  });

  it('still answers 200 when the heartbeat write fails', async() => {
    (recordSweepSuccess as jest.Mock).mockRejectedValue(new Error('db down'));

    const res = await request(app()).get('/delay-check');

    expect(res.status).toBe(200);
  });

  it('GET /sweep-watchdog runs the watchdog', async() => {
    (processSweepWatchdog as jest.Mock).mockResolvedValue({ stale: [], alerted: [] });

    const res = await request(app()).get('/sweep-watchdog');

    expect(res.status).toBe(200);
    expect(processSweepWatchdog).toHaveBeenCalledTimes(1);
  });
});

describe('sweep watchdog → outside healthcheck', () => {
  it('pings healthy when no sweep is stale', async() => {
    (processSweepWatchdog as jest.Mock).mockResolvedValue({ stale: [], alerted: [] });

    const res = await request(app()).get('/sweep-watchdog');

    expect(res.status).toBe(200);
    expect(pingHealthcheck).toHaveBeenCalledWith(true);
  });

  it('pings failure when a sweep is stale', async() => {
    (processSweepWatchdog as jest.Mock).mockResolvedValue({ stale: ['delay-check'], alerted: [] });

    await request(app()).get('/sweep-watchdog');

    expect(pingHealthcheck).toHaveBeenCalledWith(false);
  });

  it('does not ping when the watchdog itself fails, so the outside check goes late', async() => {
    (processSweepWatchdog as jest.Mock).mockRejectedValue(new Error('db down'));

    const res = await request(app()).get('/sweep-watchdog');

    expect(res.status).toBe(500);
    expect(pingHealthcheck).not.toHaveBeenCalled();
  });
});
