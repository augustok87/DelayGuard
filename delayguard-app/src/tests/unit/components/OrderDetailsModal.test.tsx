/**
 * v1.104: "View Details" on the Orders screen opens the order's carrier
 * tracking. It used to show a placeholder toast and nothing else.
 */
import React from 'react';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { OrderDetailsModal } from '../../../components/tabs/OrdersTab/OrderDetailsModal';
import { apiClient } from '../../../utils/api-client';

jest.mock('../../../utils/api-client', () => ({
  apiClient: { getOrderTracking: jest.fn() },
}));

const getOrderTracking = apiClient.getOrderTracking as jest.Mock;

const delivered = {
  orderId: '36',
  orderNumber: '#1003',
  customerName: null,
  trackingStatus: 'DELIVERED',
  trackingNumber: '6707730024',
  carrier: 'DHL Express',
  trackingUrl: 'https://www.dhl.com/track?AWB=6707730024',
  events: [
    { timestamp: '2026-11-18T19:57:11.000Z', status: 'DELIVERED', description: 'Delivered', location: 'Capital Federal-Arg' },
    { timestamp: '2026-11-17T09:00:33.000Z', status: 'IN_TRANSIT', description: 'Arrived at DHL Sort Facility BUENOS AIRES-ARG', location: 'Buenos Aires-Arg' },
  ],
};

beforeEach(() => getOrderTracking.mockReset());

describe('OrderDetailsModal', () => {
  it('renders nothing when no order is chosen', () => {
    render(<OrderDetailsModal orderId={null} onClose={jest.fn()} />);

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(getOrderTracking).not.toHaveBeenCalled();
  });

  it('loads the chosen order\'s tracking', async() => {
    getOrderTracking.mockResolvedValue({ success: true, data: delivered });

    render(<OrderDetailsModal orderId="36" onClose={jest.fn()} />);

    expect(screen.getByText(/loading tracking/i)).toBeInTheDocument();
    expect(await screen.findByText('Order #1003')).toBeInTheDocument();
    expect(getOrderTracking).toHaveBeenCalledWith('36');
  });

  it('shows the plain-word status, carrier, number and a link to the carrier', async() => {
    getOrderTracking.mockResolvedValue({ success: true, data: delivered });

    render(<OrderDetailsModal orderId="36" onClose={jest.fn()} />);

    expect(await screen.findByText('Delivered', { selector: '[data-role="tracking-status"]' })).toBeInTheDocument();
    expect(screen.getByText(/DHL Express/)).toBeInTheDocument();
    expect(screen.getByText(/6707730024/)).toBeInTheDocument();
    const link = screen.getByRole('link', { name: /track on the carrier's site/i });
    expect(link).toHaveAttribute('href', delivered.trackingUrl);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', expect.stringContaining('noopener'));
  });

  it('lists the carrier\'s updates, newest first, with their place', async() => {
    getOrderTracking.mockResolvedValue({ success: true, data: delivered });

    render(<OrderDetailsModal orderId="36" onClose={jest.fn()} />);

    const items = await screen.findAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent('Delivered');
    expect(items[0]).toHaveTextContent('Capital Federal-Arg');
    expect(items[1]).toHaveTextContent('Arrived at DHL Sort Facility BUENOS AIRES-ARG');
  });

  it('says so when the order has no tracking yet', async() => {
    getOrderTracking.mockResolvedValue({
      success: true,
      data: { ...delivered, trackingStatus: null, trackingNumber: null, carrier: null, trackingUrl: null, events: [] },
    });

    render(<OrderDetailsModal orderId="37" onClose={jest.fn()} />);

    expect(await screen.findByText(/no tracking number on this order yet/i)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /carrier's site/i })).not.toBeInTheDocument();
  });

  it('says so when tracking exists but the carrier has sent no updates', async() => {
    getOrderTracking.mockResolvedValue({ success: true, data: { ...delivered, events: [] } });

    render(<OrderDetailsModal orderId="36" onClose={jest.fn()} />);

    expect(await screen.findByText(/no carrier updates yet/i)).toBeInTheDocument();
  });

  it('shows an error when the tracking cannot be loaded', async() => {
    getOrderTracking.mockResolvedValue({ success: false, error: 'Order not found' });

    render(<OrderDetailsModal orderId="36" onClose={jest.fn()} />);

    expect(await screen.findByText(/couldn't load this order's tracking/i)).toBeInTheDocument();
  });
});
