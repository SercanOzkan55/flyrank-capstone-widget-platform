# Embeddable Widget & Lead-Capture Platform

[![FlyRank Capstone](https://img.shields.io/badge/FlyRank-Backend%20Capstone-emerald)](https://github.com/flyrank)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-blue)](https://www.typescriptlang.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Tests](https://img.shields.io/badge/Tests-34%2F34%20passing-brightgreen)](#tests)
[![Probes](https://img.shields.io/badge/Acceptance%20probes-8%2F8%20passing-brightgreen)](#acceptance-probes)

> A customer defines a widget, pastes one `<script>` tag into a website we do not
> control, and every visitor submission comes back to an endpoint hardened for the
> open internet: CORS with per-widget origin rules, per-IP and per-widget rate
> limiting, three spam controls, an IP→geo fallback chain that degrades instead of
> failing, and a confirmation side effect that can die without taking the lead
> with it.

---

## Quick start

```bash
npm install
cp .env.example .env
npm run seed
npm start
```

| What | Where |
|---|---|
| Owner dashboard | <http://localhost:3000> (API key: the value of `SEED_TENANT_A_API_KEY`, `demo_key_tenant_a` by default) |
| "Customer website" — a **different origin** | <http://localhost:5500> |
| API | <http://localhost:3000/api> |
| Widget bundle | <http://localhost:3000/widget.v1.js?id=wgt_demo_signup> |

```bash
npm test      # 34 automated tests
npm run eval  # 8 acceptance probes over real HTTP, exits non-zero on failure
```

Nothing else is required: no Docker, no database server, no API key, no credit
card. The two listeners (`3000` for the API, `5500` for the customer site) are
started by the single `npm start` command, because cross-origin behaviour cannot
be demonstrated from one port.

---

## Architecture

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ WIDGET OWNER (authenticated · Bearer API key → exactly one tenant)           │
│    └─► /api/widgets  CRUD ─► widgets.service ─► widgets.repository ──┐       │
│    └─► /api/submissions, /api/stats ─► analytics.service ────────────┤       │
└──────────────────────────────────────────────────────────────────────┼───────┘
                                                                       │
┌──────────────────────────────────────────────────────────────────────┼───────┐
│ CUSTOMER WEBSITE (any origin · http://localhost:5500)                 │       │
│    <script src="…/widget.v1.js?id=wgt_demo_signup">                   │       │
│        ├─► GET /widget.v1.js          public · immutable, 1 year      │       │
│        └─► GET /public/widgets/:id/config   public · max-age=60 · ETag│       │
│                └─► renders the form + issues an HMAC render token     │       │
└──────────────────────────────────────────────────────────────────────┼───────┘
                                                                       │
┌──────────────────────────────────────────────────────────────────────┼───────┐
│ WEBSITE VISITOR   POST /public/submissions   (public · CORS)          │       │
│                                                                       │       │
│   body size cap ────────────── too big?      → 413, parser never runs  │      │
│   envelope + field validation  bad payload?  → 400 with field details  │      │
│   origin allow list ────────── wrong origin? → 403, no ACAO header     │      │
│   rate limit (per IP, per widget)  flood?    → 429 + Retry-After       │      │
│   spam: honeypot · render token · link flood → 200, silently dropped   │      │
│   idempotency key ──────────── retry?        → 200, the existing row   │      │
│   geo enrichment  A ─(fails)─► B ─(fails)─►  store anyway, geoError set │      │
│   store submission ─────────────────────────────────────────────────►──┤      │
│   enqueue side effect (email/webhook) ── fails? → retries, then alert   │      │
│        └── never awaited: the visitor's 201 does not depend on it       │      │
└───────────────────────────────────────────────────────────────────────┼──────┘
                                                                        ▼
                                                     file-backed store (migrated,
                                                     indexed, tenant-isolated)
```

### Layers

| Layer | Files | Rule |
|---|---|---|
| HTTP | [`src/routes/`](src/routes), [`src/middleware/`](src/middleware) | Parses, authenticates, sets headers, maps errors to status codes. No business logic. |
| Services | [`src/services/`](src/services) | The submission pipeline, widget lifecycle, aggregations. Knows nothing about Express. |
| Repositories | [`src/repositories/`](src/repositories) | The only code that touches storage. Every tenant-scoped read takes a `tenantId`. |
| Store | [`src/db/store.ts`](src/db/store.ts) | Migrations, indexes, persistence. Replaceable without touching anything above. |
| Cross-cutting | [`src/enrichment/`](src/enrichment), [`src/jobs/`](src/jobs), [`src/security/`](src/security) | Geo chain, background job runner, spam controls. |

The design doc written before the code is in [DESIGN.md](DESIGN.md).

---

## API

### Public (no auth, CORS-enabled)

| Method | Path | Notes |
|---|---|---|
| `GET` | `/widget.v1.js?id=:widgetId` | Versioned bundle. `Cache-Control: public, max-age=31536000, immutable`, ETag, 304 support. |
| `GET` | `/public/widgets/:id/config` | Small payload — no tenant id, no allow list. `max-age=60`, ETag `"<id>-v<configVersion>"`. |
| `OPTIONS` | `/public/submissions` | Preflight → `204` + `Access-Control-Allow-{Origin,Methods,Headers}`, `Max-Age: 86400`. |
| `POST` | `/public/submissions` | The hardened endpoint. `201` stored · `200` duplicate/spam · `400` · `403` · `413` · `429`. |

### Authenticated (`Authorization: Bearer <api key>`)

| Method | Path | Notes |
|---|---|---|
| `POST` `GET` `PATCH` `DELETE` | `/api/widgets[/:id]` | Tenant-isolated CRUD. Another tenant's widget is `404`, never `403`. |
| `GET` | `/api/widgets/:id/embed` | Embed snippet, bundle URL, config URL. |
| `GET` | `/api/submissions?widgetId=&limit=` | Leads for this tenant only. |
| `GET` | `/api/stats` | Totals, per-widget, per-day, per-country, side-effect health. |
| `GET` | `/api/jobs`, `/api/alerts` | Background job ledger and operator alerts. |
| `GET` | `/api/system/health` | Schema version, migrations applied this boot, bundle fingerprint, provider health. |
| `POST` | `/api/system/geo-providers` | `{ "a": false, "b": true }` — kill a provider live. |
| `POST` | `/api/system/side-effect` | `{ "forceFailure": true }` — break the email/webhook live. |
| `POST` | `/api/system/drain-jobs`, `/api/system/reset-rate-limits` | Demo and probe helpers. |

The kill switches are authenticated on purpose: a public one would be a
denial-of-service button.

### Response envelope

```jsonc
// success
{ "ok": true, "data": { … }, "meta": { "total": 12, "limit": 50 } }

// failure — one shape for every 4xx and 5xx
{ "ok": false, "error": { "code": "invalid_request", "message": "…",
  "details": [ { "field": "email", "message": "must be a valid email address" } ] } }
```

---

## Try it in 60 seconds

```bash
# 1. create a widget
curl -s -X POST http://localhost:3000/api/widgets \
  -H "Authorization: Bearer demo_key_tenant_a" -H "Content-Type: application/json" \
  -d '{"type":"signup_form","title":"Join the list",
       "fields":[{"name":"email","label":"Email","type":"email","required":true,"maxLength":160}]}'
```

```bash
# 2. submit as a visitor from another origin
curl -s -X POST http://localhost:3000/public/submissions \
  -H "Content-Type: application/json" -H "Origin: http://localhost:5500" \
  -d '{"widgetId":"wgt_demo_signup","data":{"name":"Ada","email":"ada@example.com"}}'
```

```bash
# 3. read the dashboard
curl -s -H "Authorization: Bearer demo_key_tenant_a" http://localhost:3000/api/stats
```

---

## How each hard requirement is met

### CORS, including preflight

`OPTIONS /public/submissions` is answered for **any** origin: at preflight time
the browser has not told us which widget it concerns, and refusing there would
only produce an unhelpful console error. The real `POST` is where each widget's
`allowedOrigins` list is enforced — a disallowed origin gets `403` **and no
`Access-Control-Allow-Origin` header**, so the browser refuses the response too.
Implementation: [`src/routes/public.ts`](src/routes/public.ts).

### Abuse resistance

Fixed-window counters per IP **and** per widget
([`src/middleware/rateLimit.ts`](src/middleware/rateLimit.ts)). The IP bucket
stops one flooding visitor; the widget bucket stops a distributed flood against
one customer. Traffic from other IPs to other widgets is untouched, which is the
property the burst probe asserts.

Three independent spam signals ([`src/security/spam.ts`](src/security/spam.ts)):

1. **Honeypot** — an off-screen field humans never fill.
2. **Render token** — an HMAC over `widgetId + issue time`, handed out with the
   config and verified on submit. A form completed in under 1.2 s is a bot.
3. **Link flood** — more than two URLs across all fields.

A spam submission gets a response *indistinguishable* from a successful one. The
bot learns nothing; the owner sees the drop and the reason in the dashboard.

### Enrichment that degrades

`providerA → providerB → store anyway`
([`src/enrichment/geo.ts`](src/enrichment/geo.ts)). `enrichWithGeo` cannot throw:
its failure mode is a `null` geo and a recorded `geoError`. Providers can be
knocked out live via `/api/system/geo-providers`, which is how the demo and the
probes make the chain deterministic.

### Side effects that may fail

The confirmation email/webhook is **enqueued, never awaited**
([`src/jobs/sideEffectQueue.ts`](src/jobs/sideEffectQueue.ts)). It retries with
backoff, is keyed by submission id so a replayed job cannot double-send, and after
the final attempt writes an operator alert. The visitor's `201` is issued long
before any of that resolves.

### The shared requirements (§12 of the brief)

| # | Requirement | Where |
|---|---|---|
| 1 | Layered architecture | routes → services → repositories → store; see the table above |
| 2 | Validation at the boundary | zod envelope + per-widget field schema; every failure is a typed `ApiError` → 4xx |
| 3 | ≥1 background job with retries + failure alert | `src/jobs/sideEffectQueue.ts`, visible at `GET /api/jobs` and `GET /api/alerts` |
| 4 | Real persistence: migrations, indexes, tenant isolation | `src/db/store.ts` — 4 forward-only migrations, 3 indexes, repository-enforced tenancy |
| 5 | Idempotency | client `idempotencyKey` / `Idempotency-Key` header, or a derived key that collapses double-clicks |
| 6 | Secrets clean | env only; API keys stored as `sha256(pepper + key)`; lead content is never logged |
| 7 | AI cost tracked | **not applicable — this system makes no model calls.** No AI is used at runtime |
| 8 | Tests that matter | 34 deterministic tests covering every attack in §12, plus `npm run eval` |

---

## Tests

```
npm test    →  34 passed (34)
```

They cover, deterministically: CORS preflight, disallowed origin, invalid /
oversized / hostile payloads, the "never a 500" property across six malformed
bodies, rate-limit bursts and recovery, all three geo-chain outcomes, side-effect
failure with retry and alert, all three spam controls, idempotent retries, tenant
isolation on widgets *and* submissions, cache headers with ETag revalidation, and
API keys never being stored in plaintext.

## Acceptance probes

```
npm run eval  →  8/8 checks passed
```

The six probes published in §12 of the brief plus delivery-cache and
tenant-isolation checks, executed over real HTTP against a real listener. Full
transcripts are quoted in [EVIDENCE.md](EVIDENCE.md).

---

## Configuration

Every variable is documented in [.env.example](.env.example). The ones worth
knowing:

| Variable | Default | Why you would change it |
|---|---|---|
| `GEO_MODE` | `mock` | `live` calls the real free ip-api.com / ipapi.co endpoints |
| `DEMO_VISITOR_IP` | `78.171.0.1` | Localhost visitors have a private IP no provider can resolve. When set, private-IP visitors are geolocated *as if* they came from this address. The real client IP is still stored, and the dashboard shows which address was looked up. Leave empty to disable. |
| `RATE_LIMIT_MAX_PER_IP` | `20` / minute | Lower it to make the burst probe fire sooner |
| `MAX_SUBMISSION_BYTES` | `8192` | The 413 threshold |
| `API_KEY_PEPPER` | — | Mixed into the API-key hash; rotating it invalidates every key |

---

## Limitations — what this is not

Stated plainly, because a reviewer will find them anyway:

- **Storage is a JSON file, not Postgres.** It has explicit forward-only
  migrations and hash indexes, and only the repository layer touches it, so the
  swap is one file. But it is single-process, has no transactions, and rewrites
  the whole document on every write. Fine for a capstone demo, wrong for
  production.
- **The rate limiter is in-memory.** Restarting the process clears every counter,
  and two instances would each allow the full quota. Redis is the real answer.
- **`X-Forwarded-For` is trusted.** That makes the probes able to simulate
  visitors from different IPs. Behind a real proxy you would trust only the hop
  you control.
- **Geo providers are mocked by default.** `GEO_MODE=live` uses the real free
  APIs, but tests and the demo deliberately do not, so results are reproducible.
- **The confirmation email is a console line** unless `SIDE_EFFECT_MODE=webhook`.
  What is graded — and what is tested — is that its failure changes nothing for
  the visitor.
- **The widget UI is intentionally minimal.** No builder, no themes beyond
  light/dark, no A/B testing. See the explicit non-goal in
  [DESIGN.md](DESIGN.md).
- **Spam heuristics are cheap by design.** A determined attacker with a real
  browser gets through. The point is proving the layer exists and can be
  extended, not winning an arms race.

---

## Repository map

```
src/
  app.ts                     express wiring, body limit, error handlers
  server.ts                  two listeners: API :3000 + customer site :5500
  config.ts                  every tunable; secrets read from env only
  seed.ts                    two tenants, three widgets, stable demo ids
  db/store.ts                migrations, indexes, persistence
  repositories/              widgets, submissions — the only storage callers
  services/                  widgets, submissions pipeline, analytics
  routes/public.ts           bundle, config, submissions, CORS
  routes/admin.ts            CRUD, dashboard, system controls
  middleware/                auth (api key → tenant), rate limit, errors
  validation/schemas.ts      zod schemas + honeypot / render-token field names
  security/spam.ts           honeypot, HMAC render token, link-flood heuristic
  enrichment/                provider A, provider B, the fallback chain
  jobs/                      notifier + retrying background queue with alerts
  widget/bundle.ts           reads and fingerprints the bundle for ETag
  eval/runEval.ts            the 8 acceptance probes
assets/widget.js             the embeddable widget itself (vanilla JS)
customer-site/index.html     the second-origin "customer website"
public/index.html            the owner dashboard
tests/probes.test.ts         34 tests
```

## Docs

- [DESIGN.md](DESIGN.md) — the design doc written before the code
- [EVIDENCE.md](EVIDENCE.md) — one pasted proof per Definition-of-Done box
- [DEMO-SCRIPT.md](DEMO-SCRIPT.md) — the six-minute demo, step by step
- [BUILDLOG.md](BUILDLOG.md) — honest AI-usage log

## License

MIT — see [LICENSE](LICENSE).
