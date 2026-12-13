/**
 * v1.97: Settings shows the merchant's plan and offers Pro's 30-day trial.
 * The trial button opens Shopify's own plan page at the top level (the app is
 * embedded in an iframe), where Shopify handles approval and billing.
 */
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { PlanCard, pricingPlansUrl } from '../../../components/tabs/DashboardTab/PlanCard';

describe('PlanCard', () => {
  const openSpy = jest.fn();

  beforeEach(() => {
    openSpy.mockReset();
    window.open = openSpy as unknown as typeof window.open;
  });

  it('builds the Shopify plan-selection URL from the shop domain', () => {
    expect(pricingPlansUrl('delayguard-dev.myshopify.com')).toBe(
      'https://admin.shopify.com/store/delayguard-dev/charges/delayguard-2/pricing_plans',
    );
  });

  it('on Free, explains what Pro adds and offers the 30-day trial', () => {
    render(<PlanCard plan="free" shop="delayguard-dev.myshopify.com" />);

    expect(screen.getByText(/You're on the Free plan/i)).toBeInTheDocument();
    expect(screen.getByText(/carrier-reported delays/i)).toBeInTheDocument();
    expect(screen.getByText(/\$19\/month/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /start 30-day free trial/i }));

    expect(openSpy).toHaveBeenCalledWith(
      'https://admin.shopify.com/store/delayguard-dev/charges/delayguard-2/pricing_plans',
      '_top',
    );
  });

  it('on Pro, confirms carrier tracking is on and offers no trial', () => {
    render(<PlanCard plan="pro" shop="delayguard-dev.myshopify.com" />);

    expect(screen.getByText(/You're on Pro/i)).toBeInTheDocument();
    expect(screen.getByText(/carrier tracking is on/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /free trial/i })).not.toBeInTheDocument();
  });

  it('shows nothing while the plan is still loading', () => {
    const { container } = render(<PlanCard plan={null} shop="delayguard-dev.myshopify.com" />);

    expect(container).toBeEmptyDOMElement();
  });
});
