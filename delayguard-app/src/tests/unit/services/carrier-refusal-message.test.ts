/**
 * Every refusal to create an EasyPost tracker used to read "Daily EasyPost
 * tracker cap reached", including a shop that is simply on Free. On Dec. 14
 * that sent a live plan-gate test (Pro → Free) looking like a quota problem.
 * The error type stays the same, so callers are unchanged; the message and a
 * `reason` now say which rule refused.
 */
jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../../services/carrier-access', () => ({ carrierTrackingAllowed: jest.fn() }));
jest.mock('../../../services/tracker-budget', () => ({ claimTracker: jest.fn() }));

import { CarrierService, TrackerBudgetExceededError } from '../../../services/carrier-service';
import { carrierTrackingAllowed } from '../../../services/carrier-access';
import { claimTracker } from '../../../services/tracker-budget';

async function refusal(shopDomain?: string): Promise<TrackerBudgetExceededError> {
  const service = new CarrierService('EZTKtest');
  const post = jest.fn();
  (service as unknown as { client: { post: jest.Mock } }).client = { post };
  const error = await service.getTrackingInfo('1ZNEW', 'UPS', shopDomain).catch((e: unknown) => e);
  expect(post).not.toHaveBeenCalled();
  expect(error).toBeInstanceOf(TrackerBudgetExceededError);
  return error as TrackerBudgetExceededError;
}

beforeEach(() => jest.clearAllMocks());

describe('why a tracker was refused', () => {
  it('names the plan when the shop is not on Pro', async() => {
    (carrierTrackingAllowed as jest.Mock).mockResolvedValue(false);

    const error = await refusal('free-shop.myshopify.com');

    expect(error.reason).toBe('not_on_plan');
    expect(error.message).toMatch(/not on Pro/);
    expect(error.message).toMatch(/free-shop\.myshopify\.com/);
    expect(error.message).not.toMatch(/cap/i);
    expect(claimTracker).not.toHaveBeenCalled();
  });

  it('says no shop was given when the caller passed none', async() => {
    const error = await refusal(undefined);

    expect(error.reason).toBe('no_shop');
    expect(error.message).toMatch(/no shop/i);
    expect(error.message).not.toMatch(/cap/i);
  });

  it('names the tracker limit when the budget refuses', async() => {
    (carrierTrackingAllowed as jest.Mock).mockResolvedValue(true);
    (claimTracker as jest.Mock).mockResolvedValue(false);

    const error = await refusal('pro-shop.myshopify.com');

    expect(error.reason).toBe('budget');
    expect(error.message).toMatch(/limit/i);
    expect(error.message).toMatch(/1ZNEW/);
  });
});
