/**
 * The place shown under each tracking event (v1.107).
 *
 * DHL sends a city with no state ("Miami Gateway", state null). The mapper
 * joined the two with a template string, so the Orders panel showed
 * "Miami Gateway, null" to merchants on 10 of #1003's 11 events.
 */
import { CarrierService } from '../../../services/carrier-service';

jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

async function locationFor(trackingLocation: unknown): Promise<string | undefined> {
  const service = new CarrierService('EZTKtest', async() => true);
  const post = jest.fn().mockResolvedValue({
    data: {
      tracking_code: '6707730024',
      status: 'in_transit',
      tracking_details: [
        { datetime: '2026-11-16T11:15:00Z', status: 'in_transit', message: 'Departed', tracking_location: trackingLocation },
      ],
    },
  });
  (service as unknown as { client: { post: jest.Mock } }).client = { post };

  const info = await service.getTrackingInfo('6707730024', 'DHL Express', 'shop.myshopify.com');
  return info.events[0]?.location;
}

describe('tracking event location', () => {
  it('shows the city alone when the carrier sends no state', async() => {
    await expect(locationFor({ city: 'Miami Gateway', state: null })).resolves.toBe('Miami Gateway');
  });

  it('shows the city alone when the state is missing', async() => {
    await expect(locationFor({ city: 'Buenos Aires-Arg' })).resolves.toBe('Buenos Aires-Arg');
  });

  it('shows city and state when both are sent', async() => {
    await expect(locationFor({ city: 'Louisville', state: 'KY' })).resolves.toBe('Louisville, KY');
  });

  it('shows the state alone when there is no city', async() => {
    await expect(locationFor({ city: null, state: 'KY' })).resolves.toBe('KY');
  });

  it('shows nothing when there is no place at all', async() => {
    await expect(locationFor(undefined)).resolves.toBeUndefined();
    await expect(locationFor({ city: null, state: null })).resolves.toBeUndefined();
  });
});
