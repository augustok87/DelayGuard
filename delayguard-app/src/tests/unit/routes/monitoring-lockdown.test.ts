/**
 * /monitoring/* beyond /health was public: /diagnostics showed anyone the
 * Node version, uptime and memory, and /metrics + /performance served
 * request numbers nobody measured. Nothing in the repo calls them. They now
 * need the same CRON_SECRET bearer the cron routes use (v1.109); /health
 * stays open because uptime probes depend on it.
 */
import request from 'supertest';
import Koa from 'koa';
import { MonitoringService } from '../../../services/monitoring-service';

jest.mock('../../../services/monitoring-service');
jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
  logInfo: jest.fn(),
  logError: jest.fn(),
  logWarn: jest.fn(),
}));

const SECRET = 'test-cron-secret';
const LOCKED = ['/metrics', '/status', '/alerts', '/performance', '/diagnostics'];

function app(): ReturnType<Koa['callback']> {
  const { monitoringRoutes } = require('../../../routes/monitoring');
  const koa = new Koa();
  koa.use(monitoringRoutes.routes()).use(monitoringRoutes.allowedMethods());
  return koa.callback();
}

describe('/monitoring lockdown', () => {
  const originalSecret = process.env.CRON_SECRET;

  beforeAll(() => {
    process.env.CRON_SECRET = SECRET;
    const proto = MonitoringService.prototype as unknown as Record<string, jest.Mock>;
    proto.performHealthChecks.mockResolvedValue([]);
    proto.getSystemStatus.mockResolvedValue({ status: 'healthy', checks: [], metrics: null, alerts: [] });
    proto.collectSystemMetrics.mockResolvedValue({ application: { uptime: 1 } });
    proto.checkAlerts.mockResolvedValue([]);
  });

  afterAll(() => {
    if (originalSecret === undefined) {
      delete process.env.CRON_SECRET;
    } else {
      process.env.CRON_SECRET = originalSecret;
    }
  });

  it.each(LOCKED)('%s refuses a request with no secret', async(path) => {
    const response = await request(app()).get(path);
    expect(response.status).toBe(401);
  });

  it.each(LOCKED)('%s refuses a wrong secret', async(path) => {
    const response = await request(app()).get(path).set('Authorization', 'Bearer wrong');
    expect(response.status).toBe(401);
  });

  it.each(LOCKED)('%s answers with the secret', async(path) => {
    const response = await request(app()).get(path).set('Authorization', `Bearer ${SECRET}`);
    expect(response.status).not.toBe(401);
  });

  it('/health stays open with no secret', async() => {
    const response = await request(app()).get('/health');
    expect(response.status).toBe(200);
  });
});
