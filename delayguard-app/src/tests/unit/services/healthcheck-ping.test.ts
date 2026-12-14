/**
 * The sweep watchdog runs on the same Vercel Cron as the sweeps, so it cannot
 * see Vercel Cron itself stopping (sweep-watchdog.ts, "Limit"). Each watchdog
 * run therefore pings an outside check (healthchecks.io): a plain ping when
 * every sweep is fresh, `/fail` when one is stale. When the pings stop, the
 * outside service alerts. A ping must never fail the watchdog itself.
 */
jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import { pingHealthcheck } from '../../../services/healthcheck-ping';
import { logger } from '../../../utils/logger';

const URL = 'https://hc-ping.com/abc-123';

function okFetch(): jest.Mock {
  return jest.fn().mockResolvedValue({ ok: true, status: 200 });
}

beforeEach(() => jest.clearAllMocks());

describe('pingHealthcheck', () => {
  it('does nothing when no ping URL is configured', async() => {
    const fetchImpl = okFetch();
    await pingHealthcheck(true, { url: undefined, fetchImpl });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('pings the plain URL when every sweep is fresh', async() => {
    const fetchImpl = okFetch();
    await pingHealthcheck(true, { url: URL, fetchImpl });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][0]).toBe(URL);
  });

  it('pings /fail when a sweep is stale', async() => {
    const fetchImpl = okFetch();
    await pingHealthcheck(false, { url: `${URL}/`, fetchImpl });
    expect(fetchImpl.mock.calls[0][0]).toBe(`${URL}/fail`);
  });

  it('passes an abort signal so a hung ping cannot eat the 30s function budget', async() => {
    const fetchImpl = okFetch();
    await pingHealthcheck(true, { url: URL, fetchImpl });
    const init = fetchImpl.mock.calls[0][1] as { signal?: unknown };
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('never throws when the ping fails, and logs a warning', async() => {
    const fetchImpl = jest.fn().mockRejectedValue(new Error('network down'));
    await expect(pingHealthcheck(true, { url: URL, fetchImpl })).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalled();
  });

  it('logs a warning when the service answers with an error status', async() => {
    const fetchImpl = jest.fn().mockResolvedValue({ ok: false, status: 404 });
    await pingHealthcheck(true, { url: URL, fetchImpl });
    expect(logger.warn).toHaveBeenCalled();
  });
});
