import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const num = (value: string | undefined, fallback: number): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

/**
 * Every tunable lives here. Secrets are read from the environment only and are
 * never written to a log line, a response body, or the database in plaintext.
 */
export const config = {
  port: num(process.env.PORT, 3000),
  customerSitePort: num(process.env.CUSTOMER_SITE_PORT, 5500),
  publicBaseUrl: process.env.PUBLIC_BASE_URL || `http://localhost:${num(process.env.PORT, 3000)}`,

  apiKeyPepper: process.env.API_KEY_PEPPER || 'local-dev-pepper-change-me',
  seedTenantAKey: process.env.SEED_TENANT_A_API_KEY || 'demo_key_tenant_a',
  seedTenantBKey: process.env.SEED_TENANT_B_API_KEY || 'demo_key_tenant_b',

  geo: {
    mode: (process.env.GEO_MODE || 'mock') as 'mock' | 'live',
    providerAUrl: process.env.GEO_PROVIDER_A_URL || 'http://ip-api.com/json',
    providerBUrl: process.env.GEO_PROVIDER_B_URL || 'https://ipapi.co',
    timeoutMs: num(process.env.GEO_TIMEOUT_MS, 1500),
    /** Local-demo only: geolocate private-IP visitors as if they came from here. */
    demoVisitorIp: process.env.DEMO_VISITOR_IP || '',
  },

  rateLimit: {
    windowMs: num(process.env.RATE_LIMIT_WINDOW_MS, 60_000),
    maxPerIp: num(process.env.RATE_LIMIT_MAX_PER_IP, 20),
    maxPerWidget: num(process.env.RATE_LIMIT_MAX_PER_WIDGET, 60),
  },

  maxSubmissionBytes: num(process.env.MAX_SUBMISSION_BYTES, 8192),

  sideEffect: {
    mode: (process.env.SIDE_EFFECT_MODE || 'console') as 'console' | 'webhook',
    webhookUrl: process.env.SIDE_EFFECT_WEBHOOK_URL || '',
    maxAttempts: num(process.env.SIDE_EFFECT_MAX_ATTEMPTS, 3),
    retryDelayMs: num(process.env.SIDE_EFFECT_RETRY_DELAY_MS, 250),
  },

  cache: {
    bundleMaxAge: num(process.env.WIDGET_BUNDLE_MAX_AGE, 31_536_000),
    configMaxAge: num(process.env.WIDGET_CONFIG_MAX_AGE, 60),
  },
} as const;

/** The version baked into the widget bundle URL. Bump on any script change. */
export const WIDGET_BUNDLE_VERSION = 'v1';
