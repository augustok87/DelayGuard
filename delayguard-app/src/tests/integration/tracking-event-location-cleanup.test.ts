/**
 * Events saved before v1.107 carry a literal ", null" where the state was
 * missing ("Miami Gateway, null"). runMigrations cleans them once; reruns
 * match nothing. Real SQL (pg-mem), because the claim is about rows.
 *
 * pg-mem cannot re-run the whole runMigrations() (it rejects a second
 * CREATE TABLE IF NOT EXISTS), so the cleanup is its own function: these
 * tests drive it on real rows, and one test proves runMigrations calls it.
 */
jest.mock('pg', () => require('../helpers/pg-mem-schema').createMemPg());

import { Pool } from 'pg';
import { applyProductionSchema, execSql, memoryDb, selectRows } from '../helpers/pg-mem-schema';
import { cleanTrackingLocations } from '../../database/connection';

jest.mock('../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
  logInfo: jest.fn(),
  logError: jest.fn(),
  logWarn: jest.fn(),
}));

const statements: string[] = [];

beforeAll(async() => {
  memoryDb().on('query', (sql: string) => statements.push(sql));
  await applyProductionSchema();
});

function seed(id: number, location: string | null): void {
  const value = location === null ? 'NULL' : `'${location}'`;
  execSql(`INSERT INTO tracking_events (id, order_id, timestamp, status, location, description)
           VALUES (${id}, 1, '2026-11-16T11:${10 + id}:00Z', 'IN_TRANSIT', ${value}, 'Departed')`);
}

function locations(): Array<string | null> {
  return selectRows<{ location: string | null }>('SELECT location FROM tracking_events ORDER BY id')
    .map((row) => row.location);
}

describe('tracking_events location cleanup', () => {
  const pool = new Pool();

  beforeEach(() => {
    execSql('DELETE FROM tracking_events');
    execSql('DELETE FROM orders');
    execSql('DELETE FROM shops');
    execSql(`INSERT INTO shops (id, shop_domain, access_token, scope)
             VALUES (1, 'delayguard-dev.myshopify.com', 'tok', ARRAY['read_orders'])`);
    execSql(`INSERT INTO orders (id, shop_id, shopify_order_id, order_number, customer_name, status)
             VALUES (1, 1, '9301', '#1003', 'Guest', 'fulfilled')`);
  });

  it('runs as part of runMigrations', () => {
    expect(statements.some((sql) => /UPDATE\s+tracking_events\s+SET\s+location/i.test(sql))).toBe(true);
  });

  it('drops the trailing ", null" and leaves every other place alone', async() => {
    seed(1, 'Miami Gateway, null');
    seed(2, 'Capital Federal-Arg, null');
    seed(3, 'Louisville, KY');
    seed(4, '');
    seed(5, null);

    await expect(cleanTrackingLocations(pool)).resolves.toBe(2);

    expect(locations()).toEqual(['Miami Gateway', 'Capital Federal-Arg', 'Louisville, KY', '', null]);
  });

  it('changes nothing on a second run', async() => {
    seed(1, 'Miami Gateway, null');
    await cleanTrackingLocations(pool);

    await expect(cleanTrackingLocations(pool)).resolves.toBe(0);
    expect(locations()).toEqual(['Miami Gateway']);
  });
});
