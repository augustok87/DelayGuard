/**
 * Carrier tracking is the Pro feature (v1.97): it is the one that costs us
 * money per parcel, so free shops never create EasyPost spend. Trials count
 * as Pro because Shopify reports a trialing subscription as ACTIVE.
 */
import { carrierTrackingAllowed, resetCarrierAccessCache } from '../../../services/carrier-access';
import { billingService } from '../../../services/billing-service';

jest.mock('../../../services/billing-service', () => ({
  billingService: { getCurrentPlan: jest.fn() },
}));

const getCurrentPlan = billingService.getCurrentPlan as jest.Mock;

beforeEach(() => {
  getCurrentPlan.mockReset();
  resetCarrierAccessCache();
});

describe('carrierTrackingAllowed', () => {
  it.each([
    ['free', false],
    ['pro', true],
    ['enterprise', true],
  ])('plan %s → %s', async(plan, allowed) => {
    getCurrentPlan.mockResolvedValue(plan);

    await expect(carrierTrackingAllowed('shop.myshopify.com', 0)).resolves.toBe(allowed);
  });

  it('asks Shopify once per shop within ten minutes, so a sweep does not query per parcel', async() => {
    getCurrentPlan.mockResolvedValue('pro');

    await carrierTrackingAllowed('shop.myshopify.com', 0);
    await carrierTrackingAllowed('shop.myshopify.com', 9 * 60 * 1000);

    expect(getCurrentPlan).toHaveBeenCalledTimes(1);
  });

  it('asks again after ten minutes, so a downgrade takes effect', async() => {
    getCurrentPlan.mockResolvedValueOnce('pro').mockResolvedValueOnce('free');

    await expect(carrierTrackingAllowed('shop.myshopify.com', 0)).resolves.toBe(true);
    await expect(carrierTrackingAllowed('shop.myshopify.com', 11 * 60 * 1000)).resolves.toBe(false);
  });

  it('refuses when no shop is known', async() => {
    await expect(carrierTrackingAllowed('', 0)).resolves.toBe(false);
    expect(getCurrentPlan).not.toHaveBeenCalled();
  });
});
