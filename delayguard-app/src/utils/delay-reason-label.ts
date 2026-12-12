/**
 * Merchant-facing words for a delay reason. Detection stores internal codes
 * ("WAREHOUSE_DELAY") next to free-text carrier reasons ("Weather delay in
 * Memphis"); codes become plain words, free text is shown as the carrier wrote it.
 */
const LABELS: Record<string, string> = {
  WAREHOUSE_DELAY: "Not shipped yet",
  STUCK_IN_TRANSIT: "Stuck in transit",
  TRANSIT_DELAY: "Stuck in transit",
  CARRIER_DELAY: "Carrier reported a delay",
  EVENT_DELAY: "Carrier reported a delay",
  ETA_EXCEEDED: "Past its delivery date",
  DATE_DELAY: "Past its delivery date",
};

const INTERNAL_CODE = /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)+$/;

export function delayReasonLabel(reason: string): string {
  const known = LABELS[reason];
  if (known) {
    return known;
  }
  if (INTERNAL_CODE.test(reason)) {
    const words = reason.toLowerCase().replace(/_/g, " ");
    return words.charAt(0).toUpperCase() + words.slice(1);
  }
  return reason;
}
