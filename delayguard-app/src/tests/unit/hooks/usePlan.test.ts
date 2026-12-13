/**
 * v1.97: Settings reads the merchant's live plan from GET /api/plan.
 * null means "not known" — loading, or the lookup failed — and the plan box
 * stays hidden rather than guessing.
 */
import { renderHook, waitFor } from '@testing-library/react';
import { usePlan } from '../../../hooks/usePlan';
import { apiClient } from '../../../utils/api-client';

jest.mock('../../../utils/api-client', () => ({
  apiClient: { getPlan: jest.fn() },
}));

const getPlan = apiClient.getPlan as jest.Mock;

beforeEach(() => getPlan.mockReset());

describe('usePlan', () => {
  it('returns the plan the API reports', async() => {
    getPlan.mockResolvedValue({ success: true, data: { plan: 'pro' } });

    const { result } = renderHook(() => usePlan());

    await waitFor(() => expect(result.current).toBe('pro'));
  });

  it('stays null when the lookup fails', async() => {
    getPlan.mockResolvedValue({ success: false, error: 'nope' });

    const { result } = renderHook(() => usePlan());

    await waitFor(() => expect(getPlan).toHaveBeenCalled());
    expect(result.current).toBeNull();
  });
});
