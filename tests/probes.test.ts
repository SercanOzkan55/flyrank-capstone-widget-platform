import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { config } from '../src/config';
import { db } from '../src/db/store';
import { providerHealth } from '../src/enrichment/providers';
import { notifierControl } from '../src/jobs/notifier';
import { sideEffectQueue } from '../src/jobs/sideEffectQueue';
import { rateLimiter } from '../src/middleware/rateLimit';
import { seedDatabase } from '../src/seed';
import { widgetBundle } from '../src/widget/bundle';

const app = createApp();

const KEY_A = config.seedTenantAKey;
const KEY_B = config.seedTenantBKey;
const SIGNUP_WIDGET = 'wgt_demo_signup';
const CONTACT_WIDGET = 'wgt_demo_contact';
const CUSTOMER_ORIGIN = `http://localhost:${config.customerSitePort}`;
const PUBLIC_IP = '8.8.8.8';

const validLead = (suffix = '1') => ({
  name: `Visitor ${suffix}`,
  email: `visitor${suffix}@example.com`,
});

const submit = (body: unknown, opts: { origin?: string; ip?: string } = {}) => {
  const req = request(app).post('/public/submissions').send(body as object);
  if (opts.origin !== undefined) req.set('Origin', opts.origin);
  req.set('X-Forwarded-For', opts.ip ?? PUBLIC_IP);
  return req;
};

describe('FlyRank Capstone — Embeddable Widget & Lead-Capture Platform', () => {
  beforeEach(() => {
    db.reset();
    seedDatabase();
    rateLimiter.reset();
    providerHealth.reset();
    notifierControl.reset();
  });

  // -------------------------------------------------------------------------
  // Widget management + tenant isolation
  // -------------------------------------------------------------------------
  describe('Widget management API', () => {
    it('rejects unauthenticated access to the admin API with 401', async () => {
      const res = await request(app).get('/api/widgets');
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('unauthorized');
    });

    it('creates, reads, updates and deletes a widget, and returns an embed snippet', async () => {
      const created = await request(app)
        .post('/api/widgets')
        .set('Authorization', `Bearer ${KEY_A}`)
        .send({
          type: 'contact_form',
          title: 'Book a table',
          fields: [{ name: 'email', label: 'Email', type: 'email', required: true, maxLength: 160 }],
        });

      expect(created.status).toBe(201);
      expect(created.body.data.embedSnippet).toContain(`<script src="`);
      expect(created.body.data.embedSnippet).toContain(`/widget.v1.js?id=${created.body.data.id}`);
      expect(created.body.data.configVersion).toBe(1);

      const id = created.body.data.id as string;

      const read = await request(app).get(`/api/widgets/${id}`).set('Authorization', `Bearer ${KEY_A}`);
      expect(read.status).toBe(200);
      expect(read.body.data.title).toBe('Book a table');

      const updated = await request(app)
        .patch(`/api/widgets/${id}`)
        .set('Authorization', `Bearer ${KEY_A}`)
        .send({ title: 'Reserve a table' });
      expect(updated.status).toBe(200);
      expect(updated.body.data.title).toBe('Reserve a table');
      // A config change must invalidate cached copies.
      expect(updated.body.data.configVersion).toBe(2);

      const removed = await request(app)
        .delete(`/api/widgets/${id}`)
        .set('Authorization', `Bearer ${KEY_A}`);
      expect(removed.status).toBe(204);

      const gone = await request(app).get(`/api/widgets/${id}`).set('Authorization', `Bearer ${KEY_A}`);
      expect(gone.status).toBe(404);
    });

    it('rejects an invalid widget definition with a 4xx and field-level details', async () => {
      const res = await request(app)
        .post('/api/widgets')
        .set('Authorization', `Bearer ${KEY_A}`)
        .send({ type: 'not_a_type', title: '', fields: [] });

      expect(res.status).toBe(400);
      expect(res.body.error.details.length).toBeGreaterThan(0);
    });

    it('isolates tenants: tenant B cannot read, update or delete tenant A widgets', async () => {
      const asB = { Authorization: `Bearer ${KEY_B}` };

      const read = await request(app).get(`/api/widgets/${SIGNUP_WIDGET}`).set(asB);
      const update = await request(app).patch(`/api/widgets/${SIGNUP_WIDGET}`).set(asB).send({ title: 'hijacked' });
      const remove = await request(app).delete(`/api/widgets/${SIGNUP_WIDGET}`).set(asB);

      expect([read.status, update.status, remove.status]).toEqual([404, 404, 404]);

      const list = await request(app).get('/api/widgets').set(asB);
      expect(list.body.data.map((w: { id: string }) => w.id)).not.toContain(SIGNUP_WIDGET);
    });

    it('isolates submissions: a lead for tenant A never appears in tenant B dashboard', async () => {
      await submit({ widgetId: SIGNUP_WIDGET, data: validLead('iso') }, { origin: CUSTOMER_ORIGIN });

      const forA = await request(app).get('/api/submissions').set('Authorization', `Bearer ${KEY_A}`);
      const forB = await request(app).get('/api/submissions').set('Authorization', `Bearer ${KEY_B}`);

      expect(forA.body.data).toHaveLength(1);
      expect(forB.body.data).toHaveLength(0);
    });
  });

  // -------------------------------------------------------------------------
  // Delivery: versioned bundle + cached config
  // -------------------------------------------------------------------------
  describe('Widget delivery', () => {
    it('serves the versioned bundle with an immutable long cache and honours ETag', async () => {
      const res = await request(app).get(`/${widgetBundle.filename}`);
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('application/javascript');
      expect(res.headers['cache-control']).toBe(
        `public, max-age=${config.cache.bundleMaxAge}, immutable`
      );
      expect(res.headers.etag).toBe(widgetBundle.etag);

      const cached = await request(app)
        .get(`/${widgetBundle.filename}`)
        .set('If-None-Match', widgetBundle.etag);
      expect(cached.status).toBe(304);
    });

    it('serves a small, short-lived, CORS-enabled public config payload', async () => {
      const res = await request(app)
        .get(`/public/widgets/${SIGNUP_WIDGET}/config`)
        .set('Origin', CUSTOMER_ORIGIN);

      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).toBe(`public, max-age=${config.cache.configMaxAge}`);
      expect(res.headers['access-control-allow-origin']).toBe(CUSTOMER_ORIGIN);
      expect(res.headers.vary).toContain('Origin');

      // Small payload, and nothing internal leaks to the public internet.
      expect(JSON.stringify(res.body).length).toBeLessThan(2048);
      expect(res.body.data.tenantId).toBeUndefined();
      expect(res.body.data.allowedOrigins).toBeUndefined();
      expect(res.body.data.renderToken).toBeTruthy();
    });

    it('returns 304 when the cached config is still current, and a new ETag after an update', async () => {
      const first = await request(app).get(`/public/widgets/${SIGNUP_WIDGET}/config`);
      const etag = first.headers.etag;

      const revalidated = await request(app)
        .get(`/public/widgets/${SIGNUP_WIDGET}/config`)
        .set('If-None-Match', etag);
      expect(revalidated.status).toBe(304);

      await request(app)
        .patch(`/api/widgets/${SIGNUP_WIDGET}`)
        .set('Authorization', `Bearer ${KEY_A}`)
        .send({ title: 'Join our newsletter (v2)' });

      const afterUpdate = await request(app)
        .get(`/public/widgets/${SIGNUP_WIDGET}/config`)
        .set('If-None-Match', etag);
      expect(afterUpdate.status).toBe(200);
      expect(afterUpdate.headers.etag).not.toBe(etag);
    });

    it('returns 404 for an unknown widget id instead of leaking a 500', async () => {
      const res = await request(app).get('/public/widgets/wgt_does_not_exist/config');
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('not_found');
    });
  });

  // -------------------------------------------------------------------------
  // CORS
  // -------------------------------------------------------------------------
  describe('CORS', () => {
    it('answers the preflight OPTIONS request with 204 and the required headers', async () => {
      const res = await request(app)
        .options('/public/submissions')
        .set('Origin', CUSTOMER_ORIGIN)
        .set('Access-Control-Request-Method', 'POST')
        .set('Access-Control-Request-Headers', 'content-type');

      expect(res.status).toBe(204);
      expect(res.headers['access-control-allow-origin']).toBe(CUSTOMER_ORIGIN);
      expect(res.headers['access-control-allow-methods']).toContain('POST');
      expect(res.headers['access-control-allow-headers'].toLowerCase()).toContain('content-type');
      expect(res.headers['access-control-max-age']).toBe('86400');
    });

    it('rejects a disallowed origin with 403 and no Access-Control-Allow-Origin header', async () => {
      const res = await submit(
        { widgetId: SIGNUP_WIDGET, data: validLead('evil') },
        { origin: 'http://evil.example.com' }
      );

      expect(res.status).toBe(403);
      expect(res.headers['access-control-allow-origin']).toBeUndefined();
      expect(db.listSubmissionsByWidget(SIGNUP_WIDGET)).toHaveLength(0);
    });
  });

  // -------------------------------------------------------------------------
  // PROBE 1 — valid cross-origin submission
  // -------------------------------------------------------------------------
  it('PROBE 1: a valid cross-origin submission is stored, enriched and visible on the dashboard', async () => {
    const res = await submit(
      { widgetId: SIGNUP_WIDGET, data: validLead('probe1') },
      { origin: CUSTOMER_ORIGIN }
    );

    expect(res.status).toBe(201);
    expect(res.headers['access-control-allow-origin']).toBe(CUSTOMER_ORIGIN);
    expect(res.body.data.submissionId).toMatch(/^sub_/);

    const dashboard = await request(app)
      .get('/api/submissions')
      .set('Authorization', `Bearer ${KEY_A}`);

    expect(dashboard.body.data).toHaveLength(1);
    expect(dashboard.body.data[0].data.email).toBe('visitorprobe1@example.com');
    expect(dashboard.body.data[0].geo.countryCode).toBe('US');
    expect(dashboard.body.data[0].origin).toBe(CUSTOMER_ORIGIN);

    const stats = await request(app).get('/api/stats').set('Authorization', `Bearer ${KEY_A}`);
    expect(stats.body.data.totals.submissions).toBe(1);
    expect(stats.body.data.perCountry[0].countryCode).toBe('US');
  });

  // -------------------------------------------------------------------------
  // PROBE 2 — malformed and oversized payloads
  // -------------------------------------------------------------------------
  describe('PROBE 2: bad input produces clean 4xx JSON, never a 500', () => {
    it('rejects a payload that does not match the envelope', async () => {
      const res = await submit({ widgetId: SIGNUP_WIDGET }, { origin: CUSTOMER_ORIGIN });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('invalid_request');
    });

    it('rejects a payload that violates the widget field schema', async () => {
      const res = await submit(
        { widgetId: SIGNUP_WIDGET, data: { name: 'No Email Person', email: 'not-an-email' } },
        { origin: CUSTOMER_ORIGIN }
      );
      expect(res.status).toBe(400);
      expect(res.body.error.details).toContainEqual({
        field: 'email',
        message: 'must be a valid email address',
      });
    });

    it('rejects an unknown field rather than silently storing it', async () => {
      const res = await submit(
        { widgetId: SIGNUP_WIDGET, data: { ...validLead('x'), is_admin: 'true' } },
        { origin: CUSTOMER_ORIGIN }
      );
      expect(res.status).toBe(400);
      expect(res.body.error.details[0].field).toBe('is_admin');
    });

    it('rejects malformed JSON with 400', async () => {
      const res = await request(app)
        .post('/public/submissions')
        .set('Content-Type', 'application/json')
        .set('Origin', CUSTOMER_ORIGIN)
        .send('{"widgetId": "wgt_demo_signup", ');

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('invalid_json');
    });

    it('rejects an oversized payload with 413 before any handler runs', async () => {
      const res = await submit(
        {
          widgetId: SIGNUP_WIDGET,
          data: { name: 'A'.repeat(config.maxSubmissionBytes * 2), email: 'a@b.com' },
        },
        { origin: CUSTOMER_ORIGIN }
      );

      expect(res.status).toBe(413);
      expect(res.body.error.code).toBe('payload_too_large');
    });

    it('never returns a 500 for any of the hostile payloads above', async () => {
      const hostile = [
        { widgetId: SIGNUP_WIDGET, data: null },
        { widgetId: SIGNUP_WIDGET, data: { name: { $ne: 1 } } },
        { widgetId: 123, data: {} },
        { data: { email: 'a@b.com' } },
        [],
        'plain string',
      ];

      for (const payload of hostile) {
        const res = await submit(payload, { origin: CUSTOMER_ORIGIN });
        expect(res.status).toBeGreaterThanOrEqual(400);
        expect(res.status).toBeLessThan(500);
      }
    });
  });

  // -------------------------------------------------------------------------
  // PROBE 3 — rate limiting
  // -------------------------------------------------------------------------
  it('PROBE 3: a burst gets 429 with Retry-After, and legitimate traffic keeps flowing', async () => {
    const attacker = '203.0.113.9';
    const statuses: number[] = [];

    for (let i = 0; i < config.rateLimit.maxPerIp + 5; i += 1) {
      const res = await submit(
        { widgetId: CONTACT_WIDGET, data: { ...validLead(`burst${i}`), message: 'flood' } },
        { ip: attacker }
      );
      statuses.push(res.status);
    }

    const limited = statuses.filter((s) => s === 429);
    expect(limited.length).toBeGreaterThan(0);
    expect(statuses.slice(0, config.rateLimit.maxPerIp).every((s) => s < 400)).toBe(true);

    const blocked = await submit(
      { widgetId: CONTACT_WIDGET, data: { ...validLead('blocked'), message: 'still flooding' } },
      { ip: attacker }
    );
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);

    // A different visitor is unaffected: the service stays up for real users.
    const legitimate = await submit(
      { widgetId: CONTACT_WIDGET, data: { ...validLead('legit'), message: 'a real enquiry' } },
      { ip: '198.51.100.7' }
    );
    expect(legitimate.status).toBe(201);
  });

  // -------------------------------------------------------------------------
  // PROBE 4 — geo enrichment fallback chain
  // -------------------------------------------------------------------------
  describe('PROBE 4: enrichment degrades, never fails', () => {
    it('enriches through provider A when it is healthy', async () => {
      const res = await submit(
        { widgetId: SIGNUP_WIDGET, data: validLead('geoA') },
        { origin: CUSTOMER_ORIGIN }
      );
      expect(res.status).toBe(201);

      const stored = db.listSubmissionsByWidget(SIGNUP_WIDGET)[0];
      expect(stored.geo?.provider).toBe('ip-api.com');
      expect(stored.geo?.city).toBe('Mountain View');
    });

    it('falls through to provider B when provider A is down', async () => {
      providerHealth.a = false;

      const res = await submit(
        { widgetId: SIGNUP_WIDGET, data: validLead('geoB') },
        { origin: CUSTOMER_ORIGIN }
      );
      expect(res.status).toBe(201);

      const stored = db.listSubmissionsByWidget(SIGNUP_WIDGET)[0];
      expect(stored.geo?.provider).toBe('ipapi.co');
      expect(stored.geoError).toBeNull();
    });

    it('records which address the chain actually looked up', async () => {
      await submit({ widgetId: SIGNUP_WIDGET, data: validLead('lookup') }, { origin: CUSTOMER_ORIGIN });
      expect(db.listSubmissionsByWidget(SIGNUP_WIDGET)[0].enrichedFromIp).toBe(PUBLIC_IP);
    });

    it('stores a localhost visitor even though a private ip cannot be geolocated', async () => {
      const res = await request(app)
        .post('/public/submissions')
        .set('Origin', CUSTOMER_ORIGIN)
        .send({ widgetId: SIGNUP_WIDGET, data: validLead('private') });

      expect(res.status).toBe(201);
      const stored = db.listSubmissionsByWidget(SIGNUP_WIDGET)[0];
      expect(stored.enrichedFromIp).toBeTruthy();
      // Without DEMO_VISITOR_IP the row is simply stored ungeolocated; with it,
      // the demo ip is what was looked up. Either way the lead survives.
      expect(stored.geo === null || stored.geo.provider.length > 0).toBe(true);
    });

    it('stores the submission without geo when every provider is down', async () => {
      providerHealth.a = false;
      providerHealth.b = false;

      const res = await submit(
        { widgetId: SIGNUP_WIDGET, data: validLead('geoNone') },
        { origin: CUSTOMER_ORIGIN }
      );
      expect(res.status).toBe(201);

      const stored = db.listSubmissionsByWidget(SIGNUP_WIDGET)[0];
      expect(stored.geo).toBeNull();
      expect(stored.geoError).toBe('all_geo_providers_failed');
      expect(stored.data.email).toBe('visitorgeoNone@example.com');
    });
  });

  // -------------------------------------------------------------------------
  // PROBE 5 — failure-safe side effect
  // -------------------------------------------------------------------------
  describe('PROBE 5: a failing side effect never breaks the main path', () => {
    it('delivers the confirmation off the request path when healthy', async () => {
      const res = await submit(
        { widgetId: SIGNUP_WIDGET, data: validLead('sfx') },
        { origin: CUSTOMER_ORIGIN }
      );
      expect(res.status).toBe(201);

      await sideEffectQueue.drain();

      const stored = db.findSubmissionById(res.body.data.submissionId);
      expect(stored?.sideEffect.status).toBe('delivered');
      expect(notifierControl.delivered).toHaveLength(1);
    });

    it('still returns success, stores the row and raises an alert when the side effect throws', async () => {
      notifierControl.forceFailure = true;

      const res = await submit(
        { widgetId: SIGNUP_WIDGET, data: validLead('sfxfail') },
        { origin: CUSTOMER_ORIGIN }
      );

      expect(res.status).toBe(201);
      expect(res.body.ok).toBe(true);
      expect(db.listSubmissionsByWidget(SIGNUP_WIDGET)).toHaveLength(1);

      await sideEffectQueue.drain();

      const stored = db.findSubmissionById(res.body.data.submissionId);
      expect(stored?.status).toBe('stored');
      expect(stored?.sideEffect.status).toBe('failed');
      expect(stored?.sideEffect.attempts).toBe(config.sideEffect.maxAttempts);

      const alerts = db.listAlerts();
      expect(alerts).toHaveLength(1);
      expect(alerts[0].level).toBe('error');
    });
  });

  // -------------------------------------------------------------------------
  // PROBE 6 — spam control
  // -------------------------------------------------------------------------
  describe('PROBE 6: spam is dropped without telling the bot', () => {
    it('drops a submission whose honeypot field is filled', async () => {
      const res = await submit(
        {
          widgetId: SIGNUP_WIDGET,
          data: validLead('bot'),
          website_url: 'http://spam.example.com',
        },
        { origin: CUSTOMER_ORIGIN }
      );

      // Looks exactly like a success from the outside...
      expect(res.status).toBe(200);
      expect(res.body.ok).toBe(true);

      // ...but nothing was stored, and the owner can see why.
      expect(db.listSubmissionsByWidget(SIGNUP_WIDGET)).toHaveLength(0);

      const stats = await request(app).get('/api/stats').set('Authorization', `Bearer ${KEY_A}`);
      expect(stats.body.data.totals.spamBlocked).toBe(1);
      expect(db.listSpamEventsByTenant('ten_acme')[0].reason).toBe('honeypot_filled');
    });

    it('drops a link-flooded submission', async () => {
      const res = await submit(
        {
          widgetId: CONTACT_WIDGET,
          data: {
            name: 'Bot',
            email: 'bot@example.com',
            message: 'http://a.com http://b.com http://c.com http://d.com',
          },
        },
        { origin: CUSTOMER_ORIGIN }
      );

      expect(res.status).toBe(200);
      expect(db.listSubmissionsByWidget(CONTACT_WIDGET)).toHaveLength(0);
      expect(db.listSpamEventsByTenant('ten_acme').some((e) => e.reason === 'link_flood')).toBe(true);
    });

    it('lets a genuine submission through untouched', async () => {
      const res = await submit(
        { widgetId: SIGNUP_WIDGET, data: validLead('human'), website_url: '' },
        { origin: CUSTOMER_ORIGIN }
      );
      expect(res.status).toBe(201);
      expect(db.listSubmissionsByWidget(SIGNUP_WIDGET)).toHaveLength(1);
    });
  });

  // -------------------------------------------------------------------------
  // Idempotency
  // -------------------------------------------------------------------------
  describe('Idempotency', () => {
    it('stores one row when the same submission is retried with the same key', async () => {
      const body = {
        widgetId: SIGNUP_WIDGET,
        data: validLead('idem'),
        idempotencyKey: 'retry-key-0001',
      };

      const first = await submit(body, { origin: CUSTOMER_ORIGIN });
      const second = await submit(body, { origin: CUSTOMER_ORIGIN });

      expect(first.status).toBe(201);
      expect(second.status).toBe(200);
      expect(second.body.data.status).toBe('duplicate');
      expect(second.body.data.submissionId).toBe(first.body.data.submissionId);
      expect(db.listSubmissionsByWidget(SIGNUP_WIDGET)).toHaveLength(1);
    });

    it('collapses an accidental double submit even without a client key', async () => {
      const body = { widgetId: SIGNUP_WIDGET, data: validLead('doubleclick') };

      await submit(body, { origin: CUSTOMER_ORIGIN });
      await submit(body, { origin: CUSTOMER_ORIGIN });

      expect(db.listSubmissionsByWidget(SIGNUP_WIDGET)).toHaveLength(1);
    });
  });

  // -------------------------------------------------------------------------
  // Persistence & operations
  // -------------------------------------------------------------------------
  describe('Persistence and operations', () => {
    it('boots at the latest schema version', async () => {
      const res = await request(app)
        .get('/api/system/health')
        .set('Authorization', `Bearer ${KEY_A}`);

      expect(res.status).toBe(200);
      expect(res.body.data.schemaVersion).toBe(res.body.data.expectedSchemaVersion);
    });

    it('never stores an API key in plaintext', () => {
      const tenants = db.listTenants();
      expect(tenants).toHaveLength(2);
      for (const tenant of tenants) {
        expect(tenant.apiKeyHash).toMatch(/^[a-f0-9]{64}$/);
        expect(JSON.stringify(tenant)).not.toContain(KEY_A);
        expect(JSON.stringify(tenant)).not.toContain(KEY_B);
      }
    });

    it('reports aggregate stats per widget and per day', async () => {
      await submit({ widgetId: SIGNUP_WIDGET, data: validLead('s1') }, { origin: CUSTOMER_ORIGIN });
      await submit(
        { widgetId: CONTACT_WIDGET, data: { ...validLead('s2'), message: 'hello' } },
        { origin: CUSTOMER_ORIGIN }
      );

      const res = await request(app).get('/api/stats').set('Authorization', `Bearer ${KEY_A}`);
      const stats = res.body.data;

      expect(stats.totals.submissions).toBe(2);
      expect(stats.perWidget.find((w: { widgetId: string }) => w.widgetId === SIGNUP_WIDGET).submissions).toBe(1);
      expect(stats.perDay).toHaveLength(1);
      expect(stats.perDay[0].submissions).toBe(2);
    });
  });
});
