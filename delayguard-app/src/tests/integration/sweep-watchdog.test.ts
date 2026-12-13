/**
 * Sweep watchdog (v1.99).
 *
 * GitHub's scheduler silently stopped every delay check from 2026-11-23 to
 * 2026-12-12 and nobody noticed for three weeks. Each sweep now records when
 * it last succeeded, and an hourly watchdog emails support when one has not
 * succeeded in an hour — at most once every six hours per sweep.
 *
 * pg-mem with the production schema, because the claims are about rows.
 */
jest.mock('pg', () => require('../helpers/pg-mem-schema').createMemPg());

import { applyProductionSchema, execSql, selectRows } from '../helpers/pg-mem-schema';
import {
  WATCHED_SWEEPS,
  findStaleSweeps,
  processSweepWatchdog,
  recordSweepSuccess,
} from '../../services/sweep-watchdog';

jest.mock('../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
  logInfo: jest.fn(),
  logError: jest.fn(),
  logWarn: jest.fn(),
}));

const NOW = new Date('2026-12-13T18:30:00Z');
const MIN_MS = 60 * 1000;
const ago = (minutes: number): Date => new Date(NOW.getTime() - minutes * MIN_MS);

async function freshAt(at: Date, ...stale: string[]): Promise<void> {
  for (const name of WATCHED_SWEEPS) {
    if (!stale.includes(name)) {
      await recordSweepSuccess(name, new Date(at.getTime() - 5 * MIN_MS));
    }
  }
}
const allFreshExcept = (...stale: string[]): Promise<void> => freshAt(NOW, ...stale);

beforeAll(applyProductionSchema);
beforeEach(() => execSql('DELETE FROM cron_heartbeats'));

describe('recordSweepSuccess', () => {
  it('keeps one row per sweep and moves its time forward', async() => {
    await recordSweepSuccess('delay-check', ago(20));
    await recordSweepSuccess('delay-check', ago(10));

    const rows = selectRows<{ name: string; last_success_at: Date }>(
      "SELECT name, last_success_at FROM cron_heartbeats WHERE name = 'delay-check'",
    );
    expect(rows).toHaveLength(1);
    expect(new Date(rows[0].last_success_at).toISOString()).toBe(ago(10).toISOString());
  });
});

describe('findStaleSweeps', () => {
  it('watches the four ten-minute sweeps', () => {
    expect([...WATCHED_SWEEPS].sort()).toEqual(
      ['customer-sync', 'delay-check', 'notification-dispatch', 'tracking-refresh'],
    );
  });

  it('returns nothing when every sweep succeeded within the hour', async() => {
    await allFreshExcept();
    await expect(findStaleSweeps(NOW)).resolves.toEqual([]);
  });

  it('names a sweep whose last success is over an hour old', async() => {
    await allFreshExcept('notification-dispatch');
    await recordSweepSuccess('notification-dispatch', ago(61));

    await expect(findStaleSweeps(NOW)).resolves.toEqual(['notification-dispatch']);
  });

  it('names a sweep that has never recorded a success', async() => {
    await allFreshExcept('customer-sync');

    await expect(findStaleSweeps(NOW)).resolves.toEqual(['customer-sync']);
  });
});

describe('processSweepWatchdog', () => {
  it('sends nothing when every sweep is fresh', async() => {
    await allFreshExcept();
    const send = jest.fn().mockResolvedValue(undefined);

    const result = await processSweepWatchdog(send, NOW);

    expect(send).not.toHaveBeenCalled();
    expect(result).toEqual({ stale: [], alerted: [] });
  });

  it('emails once, naming the stalled sweep and when it last succeeded', async() => {
    await allFreshExcept('delay-check');
    await recordSweepSuccess('delay-check', ago(90));
    const send = jest.fn().mockResolvedValue(undefined);

    const result = await processSweepWatchdog(send, NOW);

    expect(send).toHaveBeenCalledTimes(1);
    const [subject, text] = send.mock.calls[0] as [string, string];
    expect(subject).toContain('delay-check');
    expect(text).toContain('delay-check');
    expect(text).toContain(ago(90).toISOString());
    expect(result).toEqual({ stale: ['delay-check'], alerted: ['delay-check'] });
  });

  it('does not email again within six hours for the same sweep', async() => {
    await allFreshExcept('delay-check');
    await recordSweepSuccess('delay-check', ago(90));
    const send = jest.fn().mockResolvedValue(undefined);

    await processSweepWatchdog(send, NOW);
    const later = new Date(NOW.getTime() + 5 * 60 * MIN_MS);
    await freshAt(later, 'delay-check');
    await processSweepWatchdog(send, later);

    expect(send).toHaveBeenCalledTimes(1);
  });

  it('emails again once six hours have passed and the sweep is still stalled', async() => {
    await allFreshExcept('delay-check');
    await recordSweepSuccess('delay-check', ago(90));
    const send = jest.fn().mockResolvedValue(undefined);

    await processSweepWatchdog(send, NOW);
    const later = new Date(NOW.getTime() + 6 * 60 * MIN_MS + MIN_MS);
    await freshAt(later, 'delay-check');
    await processSweepWatchdog(send, later);

    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1][0]).toBe('DelayGuard: delay-check stalled');
  });

  it('keeps the alert unclaimed when the email fails, so the next run retries', async() => {
    await allFreshExcept('delay-check');
    await recordSweepSuccess('delay-check', ago(90));
    const failing = jest.fn().mockRejectedValue(new Error('SendGrid down'));
    const send = jest.fn().mockResolvedValue(undefined);

    await expect(processSweepWatchdog(failing, NOW)).rejects.toThrow('SendGrid down');
    const later = new Date(NOW.getTime() + 60 * MIN_MS);
    await freshAt(later, 'delay-check');
    await processSweepWatchdog(send, later);

    expect(send).toHaveBeenCalledTimes(1);
  });
});
