/**
 * The merchant's plan, and Pro's 30-day free trial (v1.97).
 *
 * Pro adds carrier tracking, the feature that costs us per parcel. The trial
 * button opens Shopify's own plan-selection page at the top level, since the
 * app runs inside the admin's iframe; Shopify handles approval and billing,
 * and the app reads the result back through /api/plan.
 */
import React from 'react';
import { Button } from '../../ui/Button';
import styles from './PlanCard.module.css';

/** The app's handle in the Shopify admin (admin.shopify.com/store/<shop>/apps/<handle>). */
const APP_HANDLE = 'delayguard-2';

export function pricingPlansUrl(shop: string): string {
  const storeHandle = shop.replace(/\.myshopify\.com$/i, '');
  return `https://admin.shopify.com/store/${encodeURIComponent(storeHandle)}/charges/${APP_HANDLE}/pricing_plans`;
}

interface PlanCardProps {
  /** null while the plan is still loading. */
  plan: string | null;
  shop: string | null;
}

export function PlanCard({ plan, shop }: PlanCardProps) {
  if (!plan) {
    return null;
  }

  if (plan !== 'free') {
    return (
      <section className={styles.card} aria-label="Your plan">
        <h3 className={styles.title}>You&apos;re on Pro</h3>
        <p className={styles.text}>
          Carrier tracking is on: DelayGuard also alerts you when the carrier reports a delay or a
          parcel passes its delivery date. Includes up to 500 tracked parcels a month.
        </p>
      </section>
    );
  }

  return (
    <section className={styles.card} aria-label="Your plan">
      <h3 className={styles.title}>You&apos;re on the Free plan</h3>
      <p className={styles.text}>Pro adds carrier tracking, for $19/month after a 30-day free trial:</p>
      <ul className={styles.list}>
        <li>Carrier-reported delays (weather, missed scans, exceptions)</li>
        <li>Alerts when a parcel passes its promised delivery date</li>
        <li>Up to 500 tracked parcels a month</li>
      </ul>
      {shop && (
        <Button onClick={() => window.open(pricingPlansUrl(shop), '_top')}>
          Start 30-day free trial
        </Button>
      )}
    </section>
  );
}
