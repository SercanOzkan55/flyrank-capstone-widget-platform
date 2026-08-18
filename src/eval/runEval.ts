import http from 'http';
import { createApp } from '../app';
import { config } from '../config';
import { db } from '../db/store';
import { providerHealth } from '../enrichment/providers';
import { notifierControl } from '../jobs/notifier';
import { sideEffectQueue } from '../jobs/sideEffectQueue';
import { rateLimiter } from '../middleware/rateLimit';
import { seedDatabase } from '../seed';
import { widgetBundle } from '../widget/bundle';

/**
 * Acceptance-probe runner. The same six promises the brief publishes in §12,
 * executed over real HTTP against a real listener, so EVIDENCE.md can quote
 * output instead of claims. Exits non-zero if any probe fails.
 */

interface Check {
  probe: string;
  description: string;
  run: (base: string) => Promise<string>;
}

const KEY_A = config.seedTenantAKey;
const SIGNUP_WIDGET = 'wgt_demo_signup';
const CONTACT_WIDGET = 'wgt_demo_contact';
const CUSTOMER_ORIGIN = `http://localhost:${config.customerSitePort}`;

const post = (base: string, path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

const adminHeaders = { Authorization: `Bearer ${KEY_A}` };

/** fetch().json() is typed as unknown; every probe knows the shape it expects. */
const readJson = async <T>(res: Response): Promise<T> => (await res.json()) as T;

interface SubmitResponse {
  ok: boolean;
  message: string;
  data: { submissionId: string | null; status: string };
}

const assert = (condition: boolean, message: string): void => {
  if (!condition) throw new Error(message);
};

const CHECKS: Check[] = [
  {
    probe: 'PROBE 1',
    description: 'valid cross-origin submission is stored and visible on the dashboard',
    async run(base) {
      const res = await post(
        base,
        '/public/submissions',
        { widgetId: SIGNUP_WIDGET, data: { name: 'Eval Visitor', email: 'eval@example.com' } },
        { Origin: CUSTOMER_ORIGIN, 'X-Forwarded-For': '8.8.8.8' }
      );
      const body = await readJson<SubmitResponse>(res);
      assert(res.status === 201, `expected 201, got ${res.status}`);
      assert(
        res.headers.get('access-control-allow-origin') === CUSTOMER_ORIGIN,
        'missing Access-Control-Allow-Origin on the response'
      );

      const dash = await fetch(`${base}/api/submissions`, { headers: adminHeaders });
      const { data: rows } = await readJson<{
        data: { id: string; geo: { countryCode: string } | null }[];
      }>(dash);
      assert(rows.some((r) => r.id === body.data.submissionId), 'submission missing from dashboard');

      return `201 stored ${body.data.submissionId}, geo=${rows[0].geo?.countryCode ?? 'none'}, ACAO=${CUSTOMER_ORIGIN}`;
    },
  },
  {
    probe: 'PROBE 2',
    description: 'malformed and oversized payloads return clean 4xx, never 500',
    async run(base) {
      const malformed = await post(
        base,
        '/public/submissions',
        { widgetId: SIGNUP_WIDGET, data: { name: 'x', email: 'not-an-email' } },
        { Origin: CUSTOMER_ORIGIN }
      );
      assert(malformed.status === 400, `expected 400, got ${malformed.status}`);

      const oversized = await post(
        base,
        '/public/submissions',
        { widgetId: SIGNUP_WIDGET, data: { name: 'A'.repeat(config.maxSubmissionBytes * 2), email: 'a@b.com' } },
        { Origin: CUSTOMER_ORIGIN }
      );
      assert(oversized.status === 413, `expected 413, got ${oversized.status}`);

      const badJson = await fetch(`${base}/public/submissions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{"widgetId":',
      });
      assert(badJson.status === 400, `expected 400 for bad JSON, got ${badJson.status}`);

      return 'invalid field -> 400, oversized -> 413, broken JSON -> 400';
    },
  },
  {
    probe: 'PROBE 3',
    description: 'a burst produces 429 and legitimate traffic still succeeds',
    async run(base) {
      const attacker = '203.0.113.44';
      let limited = 0;

      for (let i = 0; i < config.rateLimit.maxPerIp + 5; i += 1) {
        const res = await post(
          base,
          '/public/submissions',
          { widgetId: CONTACT_WIDGET, data: { name: `Bot ${i}`, email: `bot${i}@example.com`, message: 'flood' } },
          { 'X-Forwarded-For': attacker }
        );
        if (res.status === 429) limited += 1;
      }
      assert(limited > 0, 'no 429 responses under a burst');

      const legit = await post(
        base,
        '/public/submissions',
        { widgetId: CONTACT_WIDGET, data: { name: 'Real Person', email: 'real@example.com', message: 'hello' } },
        { 'X-Forwarded-For': '198.51.100.20' }
      );
      assert(legit.status === 201, `legitimate request blocked with ${legit.status}`);

      return `${limited} x 429 for the attacker, 201 for the next legitimate visitor`;
    },
  },
  {
    probe: 'PROBE 4',
    description: 'geo fallback chain: A down -> B answers; both down -> stored anyway',
    async run(base) {
      await post(base, '/api/system/geo-providers', { a: false, b: true }, adminHeaders);
      const viaB = await post(
        base,
        '/public/submissions',
        { widgetId: SIGNUP_WIDGET, data: { name: 'Fallback B', email: 'fallback-b@example.com' } },
        { Origin: CUSTOMER_ORIGIN, 'X-Forwarded-For': '78.171.0.1' }
      );
      const viaBBody = await readJson<SubmitResponse>(viaB);
      const storedB = db.findSubmissionById(viaBBody.data.submissionId ?? '');
      assert(storedB?.geo?.provider === 'ipapi.co', `expected provider B, got ${storedB?.geo?.provider}`);

      await post(base, '/api/system/geo-providers', { a: false, b: false }, adminHeaders);
      const degraded = await post(
        base,
        '/public/submissions',
        { widgetId: SIGNUP_WIDGET, data: { name: 'No Geo', email: 'no-geo@example.com' } },
        { Origin: CUSTOMER_ORIGIN, 'X-Forwarded-For': '9.9.9.9' }
      );
      const degradedBody = await readJson<SubmitResponse>(degraded);
      const storedNone = db.findSubmissionById(degradedBody.data.submissionId ?? '');

      assert(degraded.status === 201, `expected 201 with both providers down, got ${degraded.status}`);
      assert(storedNone?.geo === null, 'expected no geo data');
      assert(storedNone?.geoError === 'all_geo_providers_failed', 'expected a recorded degrade reason');

      await post(base, '/api/system/geo-providers', { a: true, b: true }, adminHeaders);
      return `A down -> ${storedB?.geo?.city} via ipapi.co; both down -> 201 with geoError=all_geo_providers_failed`;
    },
  },
  {
    probe: 'PROBE 5',
    description: 'a throwing side effect does not block the submission',
    async run(base) {
      await post(base, '/api/system/side-effect', { forceFailure: true }, adminHeaders);

      const res = await post(
        base,
        '/public/submissions',
        { widgetId: SIGNUP_WIDGET, data: { name: 'Side Effect', email: 'side-effect@example.com' } },
        { Origin: CUSTOMER_ORIGIN, 'X-Forwarded-For': '8.8.8.8' }
      );
      const body = await readJson<SubmitResponse>(res);
      assert(res.status === 201, `expected 201, got ${res.status}`);

      await post(base, '/api/system/drain-jobs', {}, adminHeaders);

      const stored = db.findSubmissionById(body.data.submissionId ?? '');
      assert(stored !== undefined, 'submission was not stored');
      assert(stored?.sideEffect.status === 'failed', 'expected the side effect to be marked failed');
      assert(db.listAlerts().length > 0, 'expected a failure alert for the operator');

      await post(base, '/api/system/side-effect', { forceFailure: false }, adminHeaders);
      return `201 to the visitor, row stored, side effect failed after ${stored?.sideEffect.attempts} attempts, ${db.listAlerts().length} alert raised`;
    },
  },
  {
    probe: 'PROBE 6',
    description: 'a filled honeypot is dropped silently',
    async run(base) {
      const before = db.listSubmissionsByWidget(SIGNUP_WIDGET).length;

      const res = await post(
        base,
        '/public/submissions',
        {
          widgetId: SIGNUP_WIDGET,
          data: { name: 'Spam Bot', email: 'bot@spam.example.com' },
          website_url: 'http://spam.example.com',
        },
        { Origin: CUSTOMER_ORIGIN, 'X-Forwarded-For': '8.8.8.8' }
      );

      const after = db.listSubmissionsByWidget(SIGNUP_WIDGET).length;
      assert(res.status === 200, `expected an indistinguishable 200, got ${res.status}`);
      assert(after === before, 'a spam submission was stored');

      const stats = await fetch(`${base}/api/stats`, { headers: adminHeaders });
      const { data: totals } = await readJson<{ data: { totals: { spamBlocked: number } } }>(stats);
      const spamBlocked = totals.totals.spamBlocked;
      assert(spamBlocked > 0, 'spam was not recorded for the owner');

      return `bot saw a plain 200, 0 rows stored, spamBlocked=${spamBlocked}`;
    },
  },
  {
    probe: 'DELIVERY',
    description: 'versioned bundle is immutable-cached and the config is short-lived',
    async run(base) {
      const bundle = await fetch(`${base}/${widgetBundle.filename}`);
      const bundleCache = bundle.headers.get('cache-control') ?? '';
      assert(bundle.status === 200, `bundle returned ${bundle.status}`);
      assert(bundleCache.includes('immutable'), `bundle cache-control was "${bundleCache}"`);

      const revalidated = await fetch(`${base}/${widgetBundle.filename}`, {
        headers: { 'If-None-Match': widgetBundle.etag },
      });
      assert(revalidated.status === 304, `expected 304, got ${revalidated.status}`);

      const cfg = await fetch(`${base}/public/widgets/${SIGNUP_WIDGET}/config`, {
        headers: { Origin: CUSTOMER_ORIGIN },
      });
      const cfgCache = cfg.headers.get('cache-control') ?? '';
      assert(cfgCache.includes(`max-age=${config.cache.configMaxAge}`), `config cache-control was "${cfgCache}"`);

      return `${widgetBundle.filename} ${widgetBundle.bytes}B "${bundleCache}", 304 on ETag; config "${cfgCache}"`;
    },
  },
  {
    probe: 'ISOLATION',
    description: 'tenant B cannot reach tenant A widgets or submissions',
    async run(base) {
      const res = await fetch(`${base}/api/widgets/${SIGNUP_WIDGET}`, {
        headers: { Authorization: `Bearer ${config.seedTenantBKey}` },
      });
      assert(res.status === 404, `expected 404, got ${res.status}`);

      const subs = await fetch(`${base}/api/submissions`, {
        headers: { Authorization: `Bearer ${config.seedTenantBKey}` },
      });
      const { data: rows } = await readJson<{ data: unknown[] }>(subs);
      assert(rows.length === 0, `tenant B saw ${rows.length} submissions belonging to tenant A`);

      const anonymous = await fetch(`${base}/api/widgets`);
      assert(anonymous.status === 401, `expected 401 without a key, got ${anonymous.status}`);

      return 'cross-tenant read -> 404, cross-tenant submissions -> 0 rows, no key -> 401';
    },
  },
];

const main = async (): Promise<void> => {
  db.reset();
  seedDatabase();
  rateLimiter.reset();
  providerHealth.reset();
  notifierControl.reset();

  const server = http.createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const port = (server.address() as { port: number }).port;
  const base = `http://127.0.0.1:${port}`;

  console.log('');
  console.log('  Acceptance probes — Embeddable Widget & Lead-Capture Platform');
  console.log(`  base ${base} · geo mode ${config.geo.mode} · schema v${db.schemaVersion()}`);
  console.log('');

  let failures = 0;
  for (const check of CHECKS) {
    try {
      const detail = await check.run(base);
      console.log(`  PASS  ${check.probe.padEnd(9)} ${check.description}`);
      console.log(`        ${detail}`);
    } catch (err) {
      failures += 1;
      console.log(`  FAIL  ${check.probe.padEnd(9)} ${check.description}`);
      console.log(`        ${(err as Error).message}`);
    }
    rateLimiter.reset();
  }

  await sideEffectQueue.drain();
  await new Promise<void>((resolve) => server.close(() => resolve()));

  console.log('');
  console.log(`  ${CHECKS.length - failures}/${CHECKS.length} checks passed`);
  console.log('');

  process.exit(failures === 0 ? 0 : 1);
};

main().catch((err) => {
  console.error('[eval] crashed:', err);
  process.exit(1);
});
