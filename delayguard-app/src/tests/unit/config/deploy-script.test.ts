/**
 * `npm run deploy` runs the production migrations first (v1.111).
 *
 * Vercel does not run migrations, and runMigrations() is not called at
 * startup. v1.107 shipped a data cleanup that then sat unapplied until
 * someone ran `migrate:vercel` by hand. Migrations are additive, so running
 * them before the new code is safe for the code still serving; `&&` stops
 * the deploy if a migration fails.
 */
import * as fs from 'fs';
import * as path from 'path';

const pkg = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '../../../../package.json'), 'utf8'),
) as { scripts: Record<string, string> };

describe('npm run deploy', () => {
  const deploy = pkg.scripts.deploy;

  it('runs the production migrations, then deploys only if they succeed', () => {
    const steps = deploy.split('&&').map((step) => step.trim());
    expect(steps).toEqual(['npm run migrate:production', 'npx vercel --prod --yes']);
  });

  it('migrates with the production environment loaded from Vercel', () => {
    expect(pkg.scripts['migrate:production']).toBe(
      'npx vercel env run -e production -- npm run migrate:vercel',
    );
  });

  it('keeps migrate:vercel pointed at the real migration runner', () => {
    expect(pkg.scripts['migrate:vercel']).toContain('src/database/migrate.ts');
  });
});
