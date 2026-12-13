/**
 * Plain-text send for operational alerts (v1.99): the sweep watchdog emails
 * support without a SendGrid template, from the same verified sender and
 * through the same timeout as every other send.
 */
import { EmailService } from '../../../services/email-service';

const sgSend = jest.fn().mockResolvedValue([{ statusCode: 202 }]);
jest.mock('@sendgrid/mail', () => ({
  __esModule: true,
  default: { setApiKey: jest.fn(), send: (...args: unknown[]) => sgSend(...args) },
}));

const ORIGINAL_FROM = process.env.SENDGRID_FROM_EMAIL;
beforeEach(() => {
  sgSend.mockClear();
  process.env.SENDGRID_FROM_EMAIL = 'alerts@delayguardapp.com';
});
afterAll(() => {
  process.env.SENDGRID_FROM_EMAIL = ORIGINAL_FROM;
});

describe('EmailService.sendPlainEmail', () => {
  it('sends the subject and text to the recipient from the configured sender', async() => {
    await new EmailService('SG.test').sendPlainEmail(
      'support@delayguardapp.com',
      'DelayGuard: delay-check stalled',
      'body',
    );

    expect(sgSend).toHaveBeenCalledWith({
      to: 'support@delayguardapp.com',
      from: 'alerts@delayguardapp.com',
      subject: 'DelayGuard: delay-check stalled',
      text: 'body',
    });
  });

  it('reports a provider failure', async() => {
    sgSend.mockRejectedValueOnce(new Error('403'));

    await expect(
      new EmailService('SG.test').sendPlainEmail('a@b.com', 's', 't'),
    ).rejects.toThrow('Failed to send email');
  });
});
