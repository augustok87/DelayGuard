/**
 * The Terms of Service must describe what merchants actually buy (2026-12-13).
 *
 * Until v1.100 the published terms still sold a "50 delay alerts" Free plan,
 * a $7 Pro with SMS, an Enterprise plan with API access and white-label, a
 * 99.9% uptime commitment with service credits, and annual billing — none of
 * which exists — and carried "[Jurisdiction]" and "[Date]" placeholders.
 * Nothing checked the file, so it drifted for over a year. These tests tie
 * its pricing to billing-service.ts, the source of the Shopify plan.
 *
 * Restore an SMS clause only when the SMS copy may return (see
 * billing-plan-claims.test.ts and decision D3).
 */
import * as fs from 'fs';
import * as path from 'path';
import { billingService } from '../../../services/billing-service';

const terms = fs.readFileSync(
  path.resolve(__dirname, '../../../../../legal/terms-of-service.md'),
  'utf8',
);

describe('terms-of-service.md', () => {
  it.each([
    ['an unfilled placeholder', /\[(Jurisdiction|Date|To be provided)\]/],
    ['SMS', /\bSMS\b/],
    ['an Enterprise plan', /Enterprise/],
    ['API access', /API access/i],
    ['white-label', /white-label/i],
    ['service credits', /service credits/i],
    ['annual billing', /annual/i],
    ['the old 50-alert cap', /50 (delay )?alerts/i],
    ['the old $7 Pro price', /\$7\b/],
  ])('does not mention %s', (_label, pattern) => {
    expect(terms).not.toMatch(pattern);
  });

  it('states the Pro price, trial and parcel cap the Shopify plan charges', () => {
    const pro = billingService.getPlanConfig('pro');

    expect(terms).toContain(`$${pro.price} every 30 days`);
    expect(terms).toContain(`${pro.trial_days}-day free trial`);
    expect(terms).toContain('500 newly tracked parcels');
  });

  it('names the support mailbox, not a personal address', () => {
    expect(terms).toContain('support@delayguardapp.com');
    expect(terms).not.toMatch(/@gmail\.com/);
  });
});
