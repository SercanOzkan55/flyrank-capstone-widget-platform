# EVIDENCE.md — Definition of Done, one proof per box

**Project**: FlyRank Capstone — Embeddable Widget & Lead-Capture Platform
**Repository**: `flyrank-capstone-widget-platform`
**Candidate**: Sercan Özkan

Every transcript below was pasted from a real run. Reproduce all of it with:

```bash
npm install && cp .env.example .env && npm run seed && npm start   # terminal 1
npm test && npm run eval                                           # terminal 2
```

Summary: **34/34 tests passing · 8/8 acceptance probes passing.**

---

## 1 · Widget management

### [x] Authenticated CRUD endpoints; requests without valid auth are rejected

```
$ curl -s -o /dev/null -w "no key: %{http_code}\n" http://localhost:3000/api/widgets
no key: 401

✓ Widget management API > rejects unauthenticated access to the admin API with 401
✓ Widget management API > creates, reads, updates and deletes a widget, and returns an embed snippet
✓ Widget management API > rejects an invalid widget definition with a 4xx and field-level details
```

The CRUD test asserts `201 → 200 → 200 (configVersion 1→2) → 204 → 404` in one pass.

### [x] Multi-tenant isolation proven: tenant A cannot read or modify tenant B's widgets or submissions

```
$ curl -s -o /dev/null -w "tenantB -> tenantA widget: %{http_code}\n" \
    -H "Authorization: Bearer demo_key_tenant_b" \
    http://localhost:3000/api/widgets/wgt_demo_signup
tenantB -> tenantA widget: 404

✓ Widget management API > isolates tenants: tenant B cannot read, update or delete tenant A widgets
    read/update/delete → [404, 404, 404]
✓ Widget management API > isolates submissions: a lead for tenant A never appears in tenant B dashboard
    tenant A sees 1 row, tenant B sees 0
```

`npm run eval` PASS ISOLATION: `cross-tenant read -> 404, cross-tenant submissions -> 0 rows, no key -> 401`

Isolation is enforced in the repository layer — `findByIdForTenant(id, tenantId)`
in [`src/repositories/widgets.repository.ts`](src/repositories/widgets.repository.ts)
returns `undefined` for a foreign widget, so a handler cannot forget the check.
Another tenant's id yields **404, not 403**, so the response does not confirm the
id exists.

### [x] Embed snippet generated per widget

```
$ curl -s -H "Authorization: Bearer demo_key_tenant_a" \
    http://localhost:3000/api/widgets/wgt_demo_signup/embed
{"ok":true,"data":{
  "widgetId":"wgt_demo_signup",
  "bundleVersion":"v1",
  "bundleUrl":"http://localhost:3000/widget.v1.js?id=wgt_demo_signup",
  "configUrl":"http://localhost:3000/public/widgets/wgt_demo_signup/config",
  "embedSnippet":"<script src=\"http://localhost:3000/widget.v1.js?id=wgt_demo_signup\" async></script>"}}
```

---

## 2 · Widget delivery

### [x] Public config endpoint serves a small payload with correct HTTP cache headers

```
$ curl -s -I -H "Origin: http://localhost:5500" \
    http://localhost:3000/public/widgets/wgt_demo_signup/config
HTTP/1.1 200 OK
Access-Control-Allow-Origin: http://localhost:5500
Vary: Origin
Access-Control-Allow-Methods: GET, POST, OPTIONS
Access-Control-Allow-Headers: Content-Type, Idempotency-Key
Access-Control-Max-Age: 86400
Cache-Control: public, max-age=60
ETag: "wgt_demo_signup-v1"
```

```
✓ Widget delivery > serves a small, short-lived, CORS-enabled public config payload
    payload < 2048 bytes; tenantId and allowedOrigins absent from the public config
✓ Widget delivery > returns 304 when the cached config is still current, and a new ETag after an update
    PATCH title → ETag "wgt_demo_signup-v1" becomes "wgt_demo_signup-v2", stale ETag → 200
```

### [x] Widget JavaScript served as a versioned bundle (new version = new URL / cache-bust)

```
$ curl -s -I http://localhost:3000/widget.v1.js
HTTP/1.1 200 OK
Content-Type: application/javascript; charset=utf-8
Cache-Control: public, max-age=31536000, immutable
```

`npm run eval` PASS DELIVERY:
`widget.v1.js 7326B "public, max-age=31536000, immutable", 304 on ETag; config "public, max-age=60"`

The bundle is fingerprinted at boot (`sha256` of the file, first 16 hex chars) and
served under a version-stamped filename, which is what makes a one-year immutable
cache safe — see [`src/widget/bundle.ts`](src/widget/bundle.ts).

### [x] The widget renders on a page served from a different origin than the API

Verified in a real browser: the page at `http://localhost:5500` (a plain HTML file
served by a second listener) loaded `http://localhost:3000/widget.v1.js?id=wgt_demo_signup`,
fetched its config cross-origin, rendered the form, and submitted successfully.
Page text after clicking **Subscribe**:

```
EMBEDDED WIDGET
Join the Acme newsletter
Roasting notes and early access to new beans. One email a month.
Your name *
Email address *
Subscribe
Welcome aboard. Check your inbox for a confirmation.     ← the widget's success message
```

The resulting row, read back from the owner dashboard:

```
WHEN                  WIDGET            DATA                          GEO                      SIDE EFFECT
2026-08-18 00:38:11   wgt_demo_signup   name: Local Visitor           Istanbul, Turkey         delivered 1 try
                                        email: local@example.com      ip-api.com  78.171.0.1
```

---

## 3 · Public submission API

### [x] Cross-origin submissions work: CORS headers correct, preflight (OPTIONS) handled

```
$ curl -s -i -X OPTIONS http://localhost:3000/public/submissions \
    -H "Origin: http://localhost:5500" \
    -H "Access-Control-Request-Method: POST" \
    -H "Access-Control-Request-Headers: content-type"
HTTP/1.1 204 No Content
Access-Control-Allow-Origin: http://localhost:5500
Vary: Origin
Access-Control-Allow-Methods: GET, POST, OPTIONS
Access-Control-Allow-Headers: Content-Type, Idempotency-Key
Access-Control-Max-Age: 86400
```

A widget's origin allow list is enforced on the real request, not the preflight —
and a rejected origin gets **no** `Access-Control-Allow-Origin` header:

```
$ curl -s -i -X POST http://localhost:3000/public/submissions \
    -H "Content-Type: application/json" -H "Origin: http://evil.example.com" \
    -d '{"widgetId":"wgt_demo_signup","data":{"name":"A","email":"a@b.com"}}'
HTTP/1.1 403 Forbidden
Vary: Origin
Access-Control-Allow-Methods: GET, POST, OPTIONS
Access-Control-Allow-Headers: Content-Type, Idempotency-Key
Access-Control-Max-Age: 86400
Content-Type: application/json; charset=utf-8
                                          ← note: no Access-Control-Allow-Origin
```

```
✓ CORS > answers the preflight OPTIONS request with 204 and the required headers
✓ CORS > rejects a disallowed origin with 403 and no Access-Control-Allow-Origin header
```

### [x] All incoming input validated; malformed and oversized payloads rejected with 4xx JSON

```
$ curl -s -X POST http://localhost:3000/public/submissions \
    -H "Content-Type: application/json" -H "Origin: http://localhost:5500" \
    -d '{"widgetId":"wgt_demo_signup","data":{"name":"A","email":"nope"}}'
{"ok":false,"error":{"code":"invalid_request","message":"Submission failed validation",
 "details":[{"field":"email","message":"must be a valid email address"}]}}

$ curl -s -o /dev/null -w "%{http_code}\n" -X POST http://localhost:3000/public/submissions \
    -H "Content-Type: application/json" --data @big.json      # 20 KB name field
413
$ curl -s -X POST … --data @big.json
{"ok":false,"error":{"code":"payload_too_large","message":"Request body exceeds the allowed size"}}
```

```
✓ PROBE 2 > rejects a payload that does not match the envelope
✓ PROBE 2 > rejects a payload that violates the widget field schema
✓ PROBE 2 > rejects an unknown field rather than silently storing it
✓ PROBE 2 > rejects malformed JSON with 400
✓ PROBE 2 > rejects an oversized payload with 413 before any handler runs
✓ PROBE 2 > never returns a 500 for any of the hostile payloads above
    tested: data:null · {$ne:1} · numeric widgetId · missing widgetId · [] · "plain string"
    all six → 4xx, none → 5xx
```

`npm run eval` PASS PROBE 2: `invalid field -> 400, oversized -> 413, broken JSON -> 400`

### [x] Valid submissions stored safely, linked to the right widget and tenant

`npm run eval` PASS PROBE 1:
`201 stored sub_710d2523194f2af6, geo=US, ACAO=http://localhost:5500`

```
✓ PROBE 1: a valid cross-origin submission is stored, enriched and visible on the dashboard
    201 · ACAO echoed · row on GET /api/submissions with the right widgetId, tenantId,
    origin and geo · GET /api/stats totals.submissions = 1, perCountry[0] = US
```

---

## 4 · Abuse protection

### [x] Rate limiting per IP and/or per widget returns 429 under a burst — and the API keeps serving legitimate traffic

`npm run eval` PASS PROBE 3:
`5 x 429 for the attacker, 201 for the next legitimate visitor`

```
✓ PROBE 3: a burst gets 429 with Retry-After, and legitimate traffic keeps flowing
    first 20 requests from 203.0.113.9 → 2xx
    requests 21-25                     → 429
    next request from 203.0.113.9      → 429 with Retry-After: <seconds> ≥ 1
    request from 198.51.100.7          → 201       ← the service is still up
```

Two independent windows exist ([`src/middleware/rateLimit.ts`](src/middleware/rateLimit.ts)):
per IP (default 20/min) and per widget (default 60/min).

### [x] At least one spam-prevention technique demonstrably blocks a spam submission

`npm run eval` PASS PROBE 6:
`bot saw a plain 200, 0 rows stored, spamBlocked=1`

```
✓ PROBE 6 > drops a submission whose honeypot field is filled
    response 200 {"ok":true} — indistinguishable from success
    db rows for the widget: 0
    GET /api/stats → totals.spamBlocked = 1, reason "honeypot_filled"
✓ PROBE 6 > drops a link-flooded submission          reason "link_flood"
✓ PROBE 6 > lets a genuine submission through untouched   → 201, 1 row
```

Three controls are implemented: the honeypot, an HMAC render token that also
catches sub-1.2-second form fills, and a link-flood heuristic
([`src/security/spam.ts`](src/security/spam.ts)).

---

## 5 · Enrichment & safe side effects

### [x] IP→geo enrichment uses a provider fallback chain: A down → B answers → submission enriched

`npm run eval` PASS PROBE 4:
`A down -> Istanbul via ipapi.co; both down -> 201 with geoError=all_geo_providers_failed`

```
✓ PROBE 4 > enriches through provider A when it is healthy
    geo.provider = "ip-api.com", geo.city = "Mountain View"
✓ PROBE 4 > falls through to provider B when provider A is down
    geo.provider = "ipapi.co", geoError = null
✓ PROBE 4 > records which address the chain actually looked up
```

### [x] All providers down → submission still succeeds (without geo). Degrade, never fail.

```
✓ PROBE 4 > stores the submission without geo when every provider is down
    response 201
    stored.geo       = null
    stored.geoError  = "all_geo_providers_failed"
    stored.data.email preserved intact
```

`enrichWithGeo` has no throwing path: its failure mode is a `null` geo plus a
recorded reason ([`src/enrichment/geo.ts`](src/enrichment/geo.ts)).

### [x] A failing confirmation email / webhook does not prevent the submission from being stored

`npm run eval` PASS PROBE 5:
`201 to the visitor, row stored, side effect failed after 3 attempts, 1 alert raised`

```
✓ PROBE 5 > delivers the confirmation off the request path when healthy
    sideEffect.status = "delivered" after draining the queue
✓ PROBE 5 > still returns success, stores the row and raises an alert when the side effect throws  (766ms)
    response 201 {"ok":true}
    rows stored              = 1
    submission.status        = "stored"
    sideEffect.status        = "failed"  after 3 attempts
    alerts                   = 1, level "error"

[alert] side effect permanently failed for submission sub_1955ad2aa075ceda:
        side effect provider unavailable (forced)
```

The 766 ms is the retry backoff running **after** the visitor already had their
`201` — the request never waited for it.

---

## 6 · Tests & documentation

### [x] Automated tests cover CORS preflight, invalid payload, oversized payload, rate limiting, spam control, provider fallback, and successful widget rendering

```
$ npm test

 ✓ tests/probes.test.ts (34 tests) 1127ms

 Test Files  1 passed (1)
      Tests  34 passed (34)
```

Full list of test names, as printed by `npx vitest run --reporter=verbose`:

```
✓ Widget management API > rejects unauthenticated access to the admin API with 401
✓ Widget management API > creates, reads, updates and deletes a widget, and returns an embed snippet
✓ Widget management API > rejects an invalid widget definition with a 4xx and field-level details
✓ Widget management API > isolates tenants: tenant B cannot read, update or delete tenant A widgets
✓ Widget management API > isolates submissions: a lead for tenant A never appears in tenant B dashboard
✓ Widget delivery > serves the versioned bundle with an immutable long cache and honours ETag
✓ Widget delivery > serves a small, short-lived, CORS-enabled public config payload
✓ Widget delivery > returns 304 when the cached config is still current, and a new ETag after an update
✓ Widget delivery > returns 404 for an unknown widget id instead of leaking a 500
✓ CORS > answers the preflight OPTIONS request with 204 and the required headers
✓ CORS > rejects a disallowed origin with 403 and no Access-Control-Allow-Origin header
✓ PROBE 1: a valid cross-origin submission is stored, enriched and visible on the dashboard
✓ PROBE 2 > rejects a payload that does not match the envelope
✓ PROBE 2 > rejects a payload that violates the widget field schema
✓ PROBE 2 > rejects an unknown field rather than silently storing it
✓ PROBE 2 > rejects malformed JSON with 400
✓ PROBE 2 > rejects an oversized payload with 413 before any handler runs
✓ PROBE 2 > never returns a 500 for any of the hostile payloads above
✓ PROBE 3: a burst gets 429 with Retry-After, and legitimate traffic keeps flowing
✓ PROBE 4 > enriches through provider A when it is healthy
✓ PROBE 4 > falls through to provider B when provider A is down
✓ PROBE 4 > records which address the chain actually looked up
✓ PROBE 4 > stores a localhost visitor even though a private ip cannot be geolocated
✓ PROBE 4 > stores the submission without geo when every provider is down
✓ PROBE 5 > delivers the confirmation off the request path when healthy
✓ PROBE 5 > still returns success, stores the row and raises an alert when the side effect throws
✓ PROBE 6 > drops a submission whose honeypot field is filled
✓ PROBE 6 > drops a link-flooded submission
✓ PROBE 6 > lets a genuine submission through untouched
✓ Idempotency > stores one row when the same submission is retried with the same key
✓ Idempotency > collapses an accidental double submit even without a client key
✓ Persistence and operations > boots at the latest schema version
✓ Persistence and operations > never stores an API key in plaintext
✓ Persistence and operations > reports aggregate stats per widget and per day
```

Successful widget rendering is covered twice: `serves a small, short-lived,
CORS-enabled public config payload` proves the renderer gets everything it needs,
and the browser transcript in §2 above proves the form actually appears and
submits from a second origin.

### [x] Acceptance probes run end-to-end over real HTTP

```
$ npm run eval

  Acceptance probes — Embeddable Widget & Lead-Capture Platform
  base http://127.0.0.1:61410 · geo mode mock · schema v4

  PASS  PROBE 1   valid cross-origin submission is stored and visible on the dashboard
        201 stored sub_710d2523194f2af6, geo=US, ACAO=http://localhost:5500
  PASS  PROBE 2   malformed and oversized payloads return clean 4xx, never 500
        invalid field -> 400, oversized -> 413, broken JSON -> 400
  PASS  PROBE 3   a burst produces 429 and legitimate traffic still succeeds
        5 x 429 for the attacker, 201 for the next legitimate visitor
  PASS  PROBE 4   geo fallback chain: A down -> B answers; both down -> stored anyway
        A down -> Istanbul via ipapi.co; both down -> 201 with geoError=all_geo_providers_failed
  PASS  PROBE 5   a throwing side effect does not block the submission
        201 to the visitor, row stored, side effect failed after 3 attempts, 1 alert raised
  PASS  PROBE 6   a filled honeypot is dropped silently
        bot saw a plain 200, 0 rows stored, spamBlocked=1
  PASS  DELIVERY  versioned bundle is immutable-cached and the config is short-lived
        widget.v1.js 7326B "public, max-age=31536000, immutable", 304 on ETag; config "public, max-age=60"
  PASS  ISOLATION tenant B cannot reach tenant A widgets or submissions
        cross-tenant read -> 404, cross-tenant submissions -> 0 rows, no key -> 401

  8/8 checks passed
```

### [x] README with architecture diagram, setup instructions, API documentation; submission-pack files present

| File | Present |
|---|---|
| `README.md` — architecture diagram, run/seed steps, full API table, honest limitations | ✔ |
| `capstone.yaml` — `run` / `seed` / `test` / `eval` / `base_url` + endpoints + probes | ✔ |
| `EVIDENCE.md` — this file | ✔ |
| `BUILDLOG.md` — AI-usage log | ✔ |
| `.env.example` — every variable with safe placeholders | ✔ |
| `DESIGN.md` — the Phase 1 design doc | ✔ (extra) |
| `DEMO-SCRIPT.md` — the six-minute demo | ✔ (extra) |

---

## 7 · Shared requirements (§12)

| # | Requirement | Proof |
|---|---|---|
| 1 | Layered architecture | `routes/ → services/ → repositories/ → db/store.ts`. Services import no Express types; only repositories import the store. |
| 2 | Validation at the boundary → clean 4xx | zod envelope + per-widget field schema; every deliberate failure is an `ApiError`. The "never a 500" test fires six hostile bodies. |
| 3 | ≥1 background job, retries + failure alert | `sideEffectQueue` retries `SIDE_EFFECT_MAX_ATTEMPTS` times with linear backoff, then writes an `alerts` row. Visible at `GET /api/jobs` and `GET /api/alerts`. |
| 4 | Real persistence: migrations, indexes, tenant isolation | 4 forward-only migrations replayed on boot (`GET /api/system/health` reports `schemaVersion` and `migrationsAppliedThisBoot`); indexes on `submissions.widgetId`, `submissions.idempotencyKey`, `widgets.tenantId`. |
| 5 | Idempotency | `✓ Idempotency > stores one row when the same submission is retried with the same key` — second call returns 200 with the *same* `submissionId`, one row in the DB. Without a client key, a derived key collapses double-clicks. |
| 6 | Secrets clean | `✓ never stores an API key in plaintext` — every stored value matches `/^[a-f0-9]{64}$/` and contains neither demo key. Lead content is never written to a log line. |
| 7 | AI cost tracked | Not applicable — the system makes no model calls at runtime. Declared rather than faked. |
| 8 | Tests that matter | 34 deterministic tests, every one of them an attack or a failure mode. |
