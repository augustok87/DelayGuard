/**
 * Shopify names carriers the way a person would ("DHL Express", "UPS",
 * "FedEx", "Canada Post"); the EasyPost map is keyed by codes ("dhl_express",
 * "ups"). An exact-key lookup missed every Shopify name, so every tracker was
 * created with no carrier and EasyPost had to guess from the number (v1.103).
 */
import { CarrierService } from '../../../services/carrier-service';

jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

async function carrierSentFor(shopifyName: string): Promise<unknown> {
  const service = new CarrierService('EZTKtest', async() => true);
  const post = jest.fn().mockResolvedValue({ data: {} });
  (service as unknown as { client: { post: jest.Mock } }).client = { post };

  await service.getTrackingInfo('6707730024', shopifyName, 'shop.myshopify.com').catch(() => undefined);

  const body = post.mock.calls[0]?.[1] as { tracker: { carrier?: string } } | undefined;
  return body?.tracker.carrier;
}

describe('EasyPost carrier for a Shopify carrier name', () => {
  it.each([
    ['DHL Express', 'DHLExpress'],
    ['UPS', 'UPS'],
    ['USPS', 'USPS'],
    // FedEx through an EasyPost Wallet account is "FedExDefault": "FedEx" (and
    // no carrier at all) answers 404 CREDENTIALS_NOT_FOUND (v1.112).
    ['FedEx', 'FedExDefault'],
    ['Canada Post', 'CanadaPost'],
  ])('%s → %s', async(shopifyName, easyPost) => {
    await expect(carrierSentFor(shopifyName)).resolves.toBe(easyPost);
  });

  // Passes in both states: an unknown carrier is left for EasyPost to detect.
  it('sends no carrier for a name it does not know', async() => {
    await expect(carrierSentFor('Correo Argentino')).resolves.toBeUndefined();
  });
});
