/**
 * /monitoring/metrics/history answered with Math.random() CPU, memory,
 * query-time and success-rate numbers dressed as real history, publicly and
 * with no caller anywhere in the repo. It is removed (v1.108): an unknown
 * path is better than invented data.
 */
import request from 'supertest';
import Koa from 'koa';

jest.mock('../../../services/monitoring-service');
jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
  logInfo: jest.fn(),
  logError: jest.fn(),
  logWarn: jest.fn(),
}));

describe('GET /monitoring/metrics/history', () => {
  it('is not served', async() => {
    const { monitoringRoutes } = require('../../../routes/monitoring');
    const app = new Koa();
    app.use(monitoringRoutes.routes()).use(monitoringRoutes.allowedMethods());

    const response = await request(app.callback()).get('/metrics/history');

    expect(response.status).toBe(404);
  });
});
