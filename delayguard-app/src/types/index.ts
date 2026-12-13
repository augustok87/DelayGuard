// Core domain types
export interface OrderInfo {
  id: string;
  orderNumber: string;
  customerName: string;
  customerEmail?: string;
  customerPhone?: string;
  shopDomain: string;
  createdAt: Date;
}

export interface TrackingInfo {
  trackingNumber: string;
  carrierCode: string;
  status: string;
  estimatedDeliveryDate?: string;
  originalEstimatedDeliveryDate?: string;
  events: CarrierTrackingEvent[];
  trackingUrl?: string;
}

// Wire shape returned by ShipEngine (no DB-assigned id yet).
// Consumers: TrackingInfo.events, TrackingIngestService.ingestTracking.
export interface CarrierTrackingEvent {
  timestamp: string;
  status: string;
  location?: string;
  description: string;
}

export interface DelayDetectionResult {
  isDelayed: boolean;
  delayDays?: number;
  delayReason?:
    | "DELAYED_STATUS"
    | "EXCEPTION_STATUS"
    | "DATE_DELAY"
    | "ETA_EXCEEDED"
    | "EVENT_DELAY"
    | "WAREHOUSE_DELAY"
    | "STUCK_IN_TRANSIT";
  estimatedDelivery?: string;
  originalDelivery?: string;
  error?: string;
}

export interface DelayDetails {
  estimatedDelivery: string;
  trackingNumber: string;
  trackingUrl: string;
  delayDays: number;
  delayReason: string;
}

// Enhanced UI Types - Keep existing for backward compatibility
export interface AppSettings {
  delayThreshold: number; // Deprecated - use specific thresholds below
  // Phase 3-Rule Delay Detection: Separate thresholds for each rule
  warehouseDelayDays?: number; // Rule 1: Warehouse Delays (default: 2)
  carrierDelayDays?: number; // Rule 2: Carrier Reported Delays (default: 1)
  transitDelayDays?: number; // Rule 3: Stuck in Transit (default: 7)
  notificationTemplate: string;
  emailNotifications: boolean;
  smsNotifications: boolean;
  autoResolveDays?: number;
  enableAnalytics?: boolean;
  theme?: "light" | "dark";
  language?: string;
  // Phase 2.1: Merchant contact information for smart notification routing
  merchantEmail?: string | null;
  merchantPhone?: string | null;
  merchantName?: string | null;
  // Phase 2.1: Enable/disable toggles for each delay type
  warehouseDelaysEnabled?: boolean; // Default: true
  carrierDelaysEnabled?: boolean; // Default: true
  transitDelaysEnabled?: boolean; // Default: true
}

// Export new settings types with different names to avoid conflicts
export type {
  AppSettings as AppSettingsV2,
  DelayDetectionRules,
  NotificationPreferences,
  MonitoringConfig,
  SettingsUpdatePayload,
} from "./settings";

export {
  DEFAULT_SETTINGS as DEFAULT_SETTINGS_V2,
  validateDetectionRules,
  validateMonitoringConfig,
  validateSettings as validateSettingsV2,
  mergeWithDefaults,
} from "./settings";

// Phase 1.2: Order Line Item (Product Information)
export interface OrderLineItem {
  id: string;
  productId: string;
  title: string;
  variantTitle?: string;
  sku?: string;
  quantity: number;
  price: number;
  productType?: string;
  vendor?: string;
  imageUrl?: string;
}

export interface DelayAlert {
  id: string;
  orderId: string;
  customerName: string;
  delayDays: number;
  status: "active" | "resolved" | "dismissed";
  createdAt: string;
  resolvedAt?: string;
  customerEmail?: string;
  customerPhone?: string;
  trackingNumber?: string;
  carrierCode?: string;
  severity?: "low" | "medium" | "high" | "critical";
  delayReason?: string;
  priority?: "low" | "medium" | "high" | "critical";

  // Phase 1.1: Financial context
  totalAmount?: number; // Order total value
  currency?: string; // Order currency (USD, EUR, etc.)

  // Phase 1.2: Product information
  lineItems?: OrderLineItem[]; // Products in the order

  // Priority 3: Enhanced fields for better UX
  originalEta?: string; // Original estimated delivery date
  revisedEta?: string; // New/revised estimated delivery date from carrier
  notificationStatus?: {
    emailSent?: boolean;
    emailSentAt?: string;
    emailOpened?: boolean; // Phase 1.3: Email engagement tracking
    emailOpenedAt?: string; // Phase 1.3: When email was opened
    emailClicked?: boolean; // Phase 1.3: Email link click tracking
    emailClickedAt?: string; // Phase 1.3: When email link was clicked
    smsSent?: boolean;
    smsSentAt?: string;
  };
  suggestedActions?: string[]; // Actionable recommendations for merchant
  trackingEvents?: PersistedTrackingEvent[]; // Timeline of tracking events

  // Phase 2.1.f: customer-intelligence display fields. Populated when the
  // /api/alerts wire row carries the Phase 2.1.b-d columns
  // (delay_alerts.priority_score / priority_level + the orders financial
  // and shipping columns). All optional — the UI renders these sections
  // only when the data layer provides them.
  priorityScore?: number; // 0-100 (Phase 2.1.b 4-axis score)
  priorityLevel?: "Critical" | "High" | "Medium" | "Low";
  financialBreakdown?: {
    subtotal?: number;
    shipping?: number;
    tax?: number;
    discounts?: number;
  };
  shippingDestination?: {
    city?: string;
    provinceCode?: string;
    countryCode?: string;
    zip?: string;
  };
}

// Persisted shape (tracking_events table row, surfaced via /api/alerts).
// Consumers: DelayAlert.trackingEvents, AlertCard component.
export interface PersistedTrackingEvent {
  id: string;
  timestamp: string;
  status: string;
  description: string;
  location?: string;
  carrierStatus?: string;
}

export interface Order {
  id: string;
  orderNumber: string;
  customerName: string;
  status: string;
  trackingNumber?: string;
  carrierCode?: string;
  /** Carrier link to the parcel (v1.104). */
  trackingUrl?: string;
  /** Carrier-reported status, e.g. IN_TRANSIT, DELIVERED (v1.104). */
  trackingStatus?: string;
  createdAt: string;
  customerEmail?: string;
  totalAmount?: number;
  currency?: string;
  // Phase 1.2: Product information
  lineItems?: OrderLineItem[];
}

/** One carrier scan on an order, newest first in OrderTracking.events. */
export interface OrderTrackingEvent {
  timestamp: string;
  status: string;
  description: string;
  location: string | null;
}

/** GET /api/orders/:id/tracking — the Orders screen's details panel. */
export interface OrderTracking {
  orderId: string;
  orderNumber: string;
  customerName: string | null;
  trackingStatus: string | null;
  trackingNumber: string | null;
  carrier: string | null;
  trackingUrl: string | null;
  events: OrderTrackingEvent[];
}

// G2: every field here must be derivable from real data (/api/analytics
// or the alerts themselves). The fabricated "support ticket reduction"
// stat tile was deleted (listing req 4.3.3 bans statistics claims);
// avgResolutionTime / customerSatisfaction are optional and only
// rendered when actually computed from real data.
export interface StatsData {
  totalAlerts: number;
  activeAlerts: number;
  resolvedAlerts: number;
  avgResolutionTime?: string;
  customerSatisfaction?: string;
  totalOrders?: number;
  delayedOrders?: number;
  revenueImpact?: number;
}

// Re-export all types for easy importing
export * from "./ui";
export * from "./api";
export * from "./store";

// Additional types for hooks
export interface CreateAlertData {
  orderId: string;
  customerName: string;
  delayDays: number;
  customerEmail?: string;
  trackingNumber?: string;
  carrierCode?: string;
  priority?: "low" | "medium" | "high" | "critical";
}

export interface UpdateAlertData {
  status?: "active" | "resolved" | "dismissed";
  resolvedAt?: string;
  priority?: "low" | "medium" | "high" | "critical";
}

export interface CreateOrderData {
  orderNumber: string;
  customerName: string;
  status: string;
  trackingNumber?: string;
  carrierCode?: string;
  customerEmail?: string;
  totalAmount?: number;
  currency?: string;
}

export interface UpdateOrderData {
  status?: string;
  trackingNumber?: string;
  carrierCode?: string;
  customerEmail?: string;
  totalAmount?: number;
  currency?: string;
}

// Service interfaces
export interface DelayDetectionService {
  checkForDelays(trackingInfo: TrackingInfo): Promise<DelayDetectionResult>;
  setDelayThreshold(threshold: number): void;
  getDelayThreshold(): number;
}

export interface EmailService {
  sendDelayEmail(
    email: string,
    orderInfo: OrderInfo,
    delayDetails: DelayDetails,
  ): Promise<void>;
}

export interface SMSService {
  sendDelaySMS(
    phone: string,
    orderInfo: OrderInfo,
    delayDetails: DelayDetails,
  ): Promise<void>;
}

export interface CarrierService {
  getTrackingInfo(
    trackingNumber: string,
    carrierCode: string,
    shopDomain?: string,
  ): Promise<TrackingInfo>;
  validateTrackingNumber(
    trackingNumber: string,
    carrierCode: string,
  ): Promise<boolean>;
  getCarrierList(): Promise<Array<{ code: string; name: string }>>;
}

// Configuration types
export interface AppConfig {
  shopify: {
    apiKey: string;
    apiSecret: string;
    scopes: string[];
  };
  database: {
    url: string;
  };
  redis: {
    url: string;
  };
  easypost: {
    apiKey: string;
  };
  sendgrid: {
    apiKey: string;
  };
  twilio: {
    accountSid: string;
    authToken: string;
    phoneNumber: string;
  };
}

// Error types
export class AppError extends Error {
  constructor(
    message: string,
    public statusCode: number = 500,
    public code?: string,
    public isOperational: boolean = true,
  ) {
    super(message);
    this.name = this.constructor.name;
    Error.captureStackTrace(this, this.constructor);
  }
}

export class ValidationError extends AppError {
  public field?: string;

  constructor(
    message: string,
    code: string = "VALIDATION_ERROR",
    field?: string,
  ) {
    super(message, 400, code);
    this.field = field;
  }
}

export class NotFoundError extends AppError {
  constructor(resource: string) {
    super(`${resource} not found`, 404, "NOT_FOUND");
  }
}

export class UnauthorizedError extends AppError {
  constructor(message: string = "Unauthorized") {
    super(message, 401, "UNAUTHORIZED");
  }
}

export class ForbiddenError extends AppError {
  constructor(message: string = "Forbidden") {
    super(message, 403, "FORBIDDEN");
  }
}

export class ConflictError extends AppError {
  constructor(message: string) {
    super(message, 409, "CONFLICT");
  }
}

export class RateLimitError extends AppError {
  constructor(message: string = "Rate limit exceeded") {
    super(message, 429, "RATE_LIMIT");
  }
}

export class ExternalServiceError extends AppError {
  constructor(service: string, message: string) {
    super(
      `External service error (${service}): ${message}`,
      502,
      "EXTERNAL_SERVICE_ERROR",
    );
    this.service = service;
  }
  service: string;
}

// Webhook types
export interface ShopifyWebhook {
  id: string;
  topic: string;
  data: Record<string, unknown>;
  shop_domain: string;
  created_at: string;
}

export interface OrderUpdateWebhook extends ShopifyWebhook {
  topic: "orders/updated";
  data: {
    id: string;
    name: string;
    email: string;
    fulfillments: Array<{
      id: string;
      tracking_info: {
        number: string;
        company: string;
        url?: string;
      };
    }>;
  };
}

export interface EnhancedDashboardProps {
  settings?: AppSettings;
  alerts?: DelayAlert[];
  stats?: StatsData;
  onSave?: () => void;
  onTest?: () => void;
  onConnect?: () => void;
  onAlertAction?: (alertId: string, action: string) => void;
  onSettingsChange?: (settings: AppSettings) => void;
}

// GDPR Webhook Types
export interface GDPRDataRequestWebhook {
  shop_id: number;
  shop_domain: string;
  orders_requested: number[];
  customer: {
    id: number;
    email: string;
    phone?: string;
  };
  data_request: {
    id: number;
  };
}

export interface GDPRCustomerRedactWebhook {
  shop_id: number;
  shop_domain: string;
  customer: {
    id: number;
    email: string;
    phone?: string;
  };
  orders_to_redact: number[];
}

export interface GDPRShopRedactWebhook {
  shop_id: number;
  shop_domain: string;
}

export interface GDPRCustomerData {
  customer_id: string;
  email?: string;
  phone?: string;
  orders: Array<{
    order_id: string;
    order_number: string;
    created_at: string;
    total_amount?: number;
  }>;
  alerts: Array<{
    alert_id: string;
    created_at: string;
    delay_days: number;
    status: string;
  }>;
  fulfillments: Array<{
    tracking_number: string;
    carrier: string;
    created_at: string;
  }>;
}

// Billing Types — Shopify App Pricing (LAUNCH_PLAN WS-F F1).
// Plans are configured in the Partner Dashboard; the app only reads the
// current subscription (see services/billing-service.ts). The old local
// AppSubscription / RecurringCharge types died with the stub charge flow.
export interface ShopifySubscriptionPlan {
  name: string;
  price: number;
  trial_days: number;
  features: string[];
  monthly_alert_limit?: number;
}

export interface BillingConfig {
  plans: {
    free: ShopifySubscriptionPlan;
    pro: ShopifySubscriptionPlan;
    enterprise: ShopifySubscriptionPlan;
  };
}
