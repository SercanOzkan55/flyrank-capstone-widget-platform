export type WidgetType = 'signup_form' | 'contact_form' | 'cta_popover';

export type FieldType = 'text' | 'email' | 'textarea' | 'tel';

export interface WidgetField {
  name: string;
  label: string;
  type: FieldType;
  required: boolean;
  maxLength: number;
}

export interface Tenant {
  id: string;
  name: string;
  /** sha256(pepper + apiKey). The plaintext key is never stored. */
  apiKeyHash: string;
  createdAt: string;
}

export interface Widget {
  id: string;
  tenantId: string;
  type: WidgetType;
  title: string;
  description: string;
  fields: WidgetField[];
  buttonText: string;
  successMessage: string;
  /** Empty array = any origin may submit. Otherwise an exact-match allow list. */
  allowedOrigins: string[];
  display: {
    theme: 'light' | 'dark';
    position: 'inline' | 'bottom-right' | 'bottom-left';
    delaySeconds: number;
  };
  /** Bumped on every update so cached configs can be invalidated by ETag. */
  configVersion: number;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface GeoData {
  provider: string;
  country: string | null;
  countryCode: string | null;
  city: string | null;
  region: string | null;
  latitude: number | null;
  longitude: number | null;
}

export type SubmissionStatus = 'stored' | 'rejected_spam';

export interface Submission {
  id: string;
  widgetId: string;
  tenantId: string;
  /** Deterministic key: retrying the same submission must not create a row. */
  idempotencyKey: string;
  data: Record<string, string>;
  ip: string;
  userAgent: string | null;
  origin: string | null;
  geo: GeoData | null;
  /** The address the enrichment chain actually looked up (see DEMO_VISITOR_IP). */
  enrichedFromIp: string;
  /** Non-null when the enrichment chain degraded, e.g. "all providers failed". */
  geoError: string | null;
  status: SubmissionStatus;
  sideEffect: {
    status: 'pending' | 'delivered' | 'failed';
    attempts: number;
    lastError: string | null;
  };
  createdAt: string;
}

export interface SpamEvent {
  id: string;
  widgetId: string;
  reason: string;
  ip: string;
  createdAt: string;
}

export interface JobRecord {
  id: string;
  type: 'side_effect';
  submissionId: string;
  attempts: number;
  status: 'queued' | 'running' | 'delivered' | 'failed';
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AlertRecord {
  id: string;
  level: 'warning' | 'error';
  message: string;
  context: Record<string, unknown>;
  createdAt: string;
}
