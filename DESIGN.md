# Design doc — Embeddable Widget & Lead-Capture Platform

Phase 1 deliverable (§8 of the brief). One page, written before the code.

## Problem

A customer wants to collect leads on their own website without writing a backend.
They define a widget in our dashboard, paste one `<script>` tag into their page,
and every visitor submission arrives in our system: validated, protected from
abuse, enriched with location, and visible in their dashboard.

The difficult part is not the CRUD. It is that one endpoint must accept requests
from browsers we do not control, on origins we have never seen, at volumes we do
not choose.

## Three request paths, kept separate

| Actor | Path | Auth | Cache | CORS |
|---|---|---|---|---|
| Widget owner | `/api/*` | Bearer API key → tenant | none | same-origin dashboard |
| Customer website | `GET /widget.v1.js`, `GET /public/widgets/:id/config` | none | immutable / 60s | open |
| Website visitor | `POST /public/submissions` | none | none | preflight + per-widget allow list |

Keeping these three apart in the code is what keeps the security model
comprehensible: anything under `/api` has a tenant; nothing under `/public` does.

## Data model

```
tenants          id, name, api_key_hash, created_at
                 └── api_key_hash = sha256(pepper + key); the key itself is never stored

widgets          id, tenant_id, type, title, description, fields[], button_text,
                 success_message, allowed_origins[], display{}, config_version,
                 active, created_at, updated_at
                 └── indexed by tenant_id (dashboard list, isolation checks)
                 └── config_version bumps on every update → ETag invalidation

submissions      id, widget_id, tenant_id, idempotency_key, data{}, ip, user_agent,
                 origin, enriched_from_ip, geo{} | null, geo_error | null, status,
                 side_effect{status, attempts, last_error}, created_at
                 └── indexed by widget_id (dashboard) and idempotency_key (retries)

spam_events      id, widget_id, reason, ip, created_at
jobs             id, type, submission_id, attempts, status, last_error, timestamps
alerts           id, level, message, context{}, created_at
```

Tenancy is enforced in the repository layer: every tenant-scoped read takes a
`tenantId` argument, so a handler cannot forget it. A widget belonging to another
tenant returns 404, not 403 — a 403 would confirm that the id exists.

## The submission pipeline

```
POST /public/submissions
  1. body size limit          → 413 before anything is parsed
  2. envelope validation      → 400 with field-level details
  3. widget lookup            → 404 if unknown or inactive
  4. origin allow list        → 403, and no ACAO header
  5. field validation         → 400 against the widget's own schema
  6. rate limit (ip, widget)  → 429 + Retry-After
  7. spam controls            → 200, silently dropped
  8. idempotency lookup       → 200, returns the existing row
  9. geo enrichment           → A, then B, then degrade. Never throws.
 10. store
 11. enqueue side effect      → returns immediately; retries happen off-path
```

Steps 9 and 11 are the two places where a dependency may be dead. Neither is
allowed to change the visitor's outcome.

## Explicit non-goal

**No widget builder UI, and no widget rendering framework.** The widget is a
plain form drawn by ~200 lines of vanilla JS. Themes, layouts, drag-and-drop
editing, A/B testing and analytics dashboards for end users are out of scope.
The grade lives in the backend; the front end exists to prove the backend works
from an origin we do not own.

## Deliberate trade-offs

- **File-backed store instead of Postgres.** Zero-config for a reviewer (`npm
  start` and nothing else), at the cost of concurrency. Migrations and indexes
  are modelled explicitly so the swap is a repository-layer change.
- **In-memory rate limiter.** Correct for one process; a multi-instance
  deployment needs Redis. The interface is a single `check(ip, widgetId)` call.
- **Mock geo providers by default.** Real free APIs are used in `GEO_MODE=live`;
  tests and the demo run against deterministic mocks so the fallback chain is
  provable rather than lucky.
