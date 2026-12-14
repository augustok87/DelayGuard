/**
 * The Privacy Policy must describe what the app actually does with data
 * (v1.105). The listing links it.
 *
 * Until v1.105 it named ShipEngine as the carrier processor while tracking
 * numbers go to EasyPost (not named at all), promised SMS through Twilio
 * (SMS is off; 0 messages ever sent), analytics and marketing cookies (the
 * app sets only CSRF and sign-in cookies and loads no analytics), SOC 2 and
 * ISO 27001 certifications and Privacy Shield (none held; Privacy Shield was
 * invalidated in 2020), a two-year retention that contradicts deleting a
 * shop's data on Shopify's redact request, a personal Gmail contact, and
 * "[Date]" / "[To be provided]" placeholders.
 */
import * as fs from 'fs';
import * as path from 'path';

const policy = fs.readFileSync(
  path.resolve(__dirname, '../../../../legal/privacy-policy.md'),
  'utf8',
);

describe('served privacy-policy.md', () => {
  it.each([
    ['an unfilled placeholder', /\[(Date|To be provided|Jurisdiction)\]/],
    ['ShipEngine, which the app does not use', /ShipEngine/i],
    // SendGrid belongs to Twilio Inc., so the name may appear as its owner.
    ['SMS, which is off', /\bSMS\b|text message/i],
    ['analytics or marketing cookies', /(analytics|marketing) cookies/i],
    ['a certification it does not hold', /SOC 2|ISO 27001|Privacy Shield/i],
    ['a personal address', /@gmail\.com/],
    ['the two-year retention', /2 years/i],
  ])('does not mention %s', (_label, pattern) => {
    expect(policy).not.toMatch(pattern);
  });

  it.each(['Shopify', 'EasyPost', 'SendGrid', 'Vercel', 'Neon', 'Upstash'])(
    'names %s, which receives data',
    provider => {
      expect(policy).toContain(provider);
    },
  );

  it('names the support mailbox and the redact-based deletion', () => {
    expect(policy).toContain('support@delayguardapp.com');
    expect(policy).toMatch(/redact/i);
  });
});

// v1.105: GitHub Pages carried hand-written copies of both documents that
// kept the old claims; they now redirect to the pages the app serves.
describe('GitHub Pages legal copies', () => {
  it.each(['terms-of-service', 'privacy-policy'])('docs/%s.html redirects to the live page', name => {
    const html = fs.readFileSync(path.resolve(__dirname, `../../../../../docs/${name}.html`), 'utf8');

    expect(html).toContain(`url=https://delayguard-api.vercel.app/legal/${name}`);
    expect(html).not.toMatch(/\bSMS\b|Enterprise|ShipEngine|SOC 2/);
  });
});
