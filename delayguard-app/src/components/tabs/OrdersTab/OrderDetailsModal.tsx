/**
 * The order's carrier tracking, opened from "View Details" on the Orders
 * screen (v1.104). Fetches GET /api/orders/:id/tracking when an order is
 * chosen; renders nothing when none is.
 */
import React, { useEffect, useState } from 'react';
import { Modal } from '../../ui/Modal';
import { apiClient } from '../../../utils/api-client';
import type { OrderTracking } from '../../../types';
import styles from './OrderDetailsModal.module.css';

interface OrderDetailsModalProps {
  orderId: string | null;
  onClose: () => void;
}

const STATUS_WORDS: Record<string, string> = {
  PRE_TRANSIT: 'Label created',
  IN_TRANSIT: 'In transit',
  OUT_FOR_DELIVERY: 'Out for delivery',
  DELIVERED: 'Delivered',
  AVAILABLE_FOR_PICKUP: 'Ready for pickup',
  RETURN_TO_SENDER: 'Returning to sender',
  FAILURE: 'Delivery problem',
  EXCEPTION: 'Delivery problem',
  DELAYED: 'Delayed',
};

function statusInWords(status: string | null): string {
  if (!status) return 'No carrier status yet';
  return STATUS_WORDS[status] ?? status.replace(/_/g, ' ').toLowerCase();
}

function formatWhen(iso: string): string {
  return new Date(iso).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

type LoadState =
  | { kind: 'loading' }
  | { kind: 'error' }
  | { kind: 'ready'; tracking: OrderTracking };

export function OrderDetailsModal({ orderId, onClose }: OrderDetailsModalProps) {
  const [state, setState] = useState<LoadState>({ kind: 'loading' });

  useEffect(() => {
    if (!orderId) return;
    let cancelled = false;
    setState({ kind: 'loading' });
    apiClient
      .getOrderTracking(orderId)
      .then(response => {
        if (cancelled) return;
        setState(
          response.success && response.data
            ? { kind: 'ready', tracking: response.data }
            : { kind: 'error' },
        );
      })
      .catch(() => {
        if (!cancelled) setState({ kind: 'error' });
      });
    return () => {
      cancelled = true;
    };
  }, [orderId]);

  if (!orderId) return null;

  const title = state.kind === 'ready' ? `Order ${state.tracking.orderNumber}` : 'Order details';

  return (
    <Modal isOpen onClose={onClose} title={title} size="md">
      {state.kind === 'loading' && <p className={styles.muted}>Loading tracking…</p>}

      {state.kind === 'error' && (
        <p className={styles.error}>{"Couldn't load this order's tracking. Close this and try again."}</p>
      )}

      {state.kind === 'ready' && <TrackingBody tracking={state.tracking} />}
    </Modal>
  );
}

function TrackingBody({ tracking }: { tracking: OrderTracking }) {
  if (!tracking.trackingNumber) {
    return (
      <p className={styles.muted}>
        No tracking number on this order yet. It appears here once the order is fulfilled with tracking.
      </p>
    );
  }

  return (
    <div className={styles.body}>
      <div className={styles.summary}>
        <span className={styles.status} data-role="tracking-status">
          {statusInWords(tracking.trackingStatus)}
        </span>
        <span className={styles.muted}>
          {tracking.carrier ?? 'Carrier'} · {tracking.trackingNumber}
        </span>
        {tracking.trackingUrl && (
          <a
            className={styles.link}
            href={tracking.trackingUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            {"Track on the carrier's site"}
          </a>
        )}
      </div>

      {tracking.events.length === 0 ? (
        <p className={styles.muted}>No carrier updates yet. They usually appear within an hour of shipping.</p>
      ) : (
        <ol className={styles.timeline} aria-label="Carrier updates, newest first">
          {tracking.events.map(event => (
            <li key={`${event.timestamp}-${event.status}`} className={styles.event}>
              <span className={styles.eventWhen}>{formatWhen(event.timestamp)}</span>
              <span className={styles.eventWhat}>{event.description}</span>
              {event.location && <span className={styles.muted}>{event.location}</span>}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

OrderDetailsModal.displayName = 'OrderDetailsModal';
