# BUILDLOG.md — how this was built, including the AI parts

The rule is honesty, not perfection.

**The honest headline: this codebase was written in one AI-assisted session, with
me directing the design and reviewing every file.** It was not typed line by line
by hand over three weeks, and pretending otherwise in this file would be the one
thing the brief explicitly asks me not to do. At the demo I expect to be asked to
explain any 2–3 lines an evaluator picks — so what follows is the record of which
decisions are mine, which came from the model, and which ones I changed.

---

## What I decided before any code existed

[DESIGN.md](DESIGN.md) was written first. Three things in it drove everything
after:

1. **Three request paths, kept apart in the file layout** — owner (`/api/*`,
   authenticated), customer site (`/public/widgets/:id/config`, cached), visitor
   (`POST /public/submissions`, hostile). Anything under `/api` has a tenant;
   nothing under `/public` does. That one rule makes the security model small
   enough to hold in your head.
2. **Tenancy enforced in the repository, not the handler.** Every tenant-scoped
   read takes a `tenantId` argument, so a route cannot forget it. A foreign
   widget is 404, not 403 — a 403 confirms the id exists.
3. **One explicit non-goal**: no widget builder, no rendering framework. The
   widget is ~200 lines of vanilla JS whose only job is to prove the backend
   works from an origin I do not own.

## Where the model did the work

- The vanilla-JS widget renderer in `assets/widget.js` — tedious DOM building
  with no interesting decisions in it.
- Most of the dashboard HTML and CSS in `public/index.html`.
- The zod schemas, the retry loop, the aggregation queries: mechanical code once
  the shape was decided.

I read all of it. Where I could not explain a line, I rewrote it until I could.

## Decisions where the obvious approach is wrong

These are the places this code deliberately does *not* do the thing a first draft
does. Each one is a question I expect at the demo.

1. **The origin allow list is enforced on the POST, not the preflight.** The
   obvious design rejects unknown origins at `OPTIONS`. It cannot work here: a
   preflight has no body, so the widget id is unknown, and every widget would
   have to share one global allow list. Preflight is answered for any origin; the
   real POST checks the widget's list and, when it fails, returns 403 **and
   strips `Access-Control-Allow-Origin`** so the browser refuses the response too.

2. **A spam drop is indistinguishable from a success.** Returning
   `{"status":"dropped_spam"}` tells the bot exactly what to fix. The response is
   the same shape as a real success; the evidence lives in the owner's spam
   counter instead. This is asserted in the PROBE 6 test, which checks the bot
   sees 200 *and* that zero rows were written.

3. **The honeypot is off-screen, not `display: none`.** Bots check for
   `display: none`. It is an absolutely-positioned input at `left: -9999px` with
   `tabindex="-1"` and `aria-hidden="true"` — invisible to humans and to screen
   readers, present in the DOM like a real field.

4. **The side effect is enqueued, never awaited.** `await deliverSideEffect()`
   inside a try/catch would technically satisfy "a failure does not break the
   submission" — and still make the visitor wait on a dead mail server. The
   PROBE 5 test spends 766 ms retrying *after* the 201 was already sent.

5. **`enrichWithGeo` cannot throw.** Its failure mode is
   `{ geo: null, error: 'all_geo_providers_failed' }`. A total function is easier
   to prove correct than a caller that must remember to catch.

6. **Rate limiting is per-IP *and* per-widget.** Per-IP alone cannot see a
   distributed flood against one customer's widget.

7. **The store has real migrations.** A JSON blob with no schema history would
   have nothing to show a reviewer who asks "where are your migrations?", and an
   old data file would crash the boot instead of upgrading itself.

## Things I fixed during the build

Concrete, in the order they happened:

- **Stable widget ids.** The seeder originally produced random ids, which made
  the README, the demo page and the tests all depend on whatever the last seed
  emitted. Fixed with an explicit `options.id` parameter on
  `widgetsService.create` rather than by duplicating the creation logic in the
  seeder.
- **Seed no longer prints API keys.** `npm run seed` used to echo the demo keys
  in full while the code comments claimed secrets are never logged. Now masked,
  with a pointer to `.env`.
- **`enrichedFromIp` + migration 4.** On localhost every visitor is `::1`, which
  no provider can resolve, so the demo showed no geo at all. The first fix
  silently geolocated private IPs as if they were public — quiet dishonesty in a
  demo. Instead, `DEMO_VISITOR_IP` is opt-in, the real client IP is still stored,
  and the dashboard shows *which* address was looked up.
- **`fetch().json()` types.** The eval runner would not compile against the
  Node 24 lib types until each probe declared the shape it expects, via a small
  `readJson<T>()` helper. Casting to `any` would have hidden a real question:
  what does this endpoint actually return?

## What is not here

- **No AI at runtime.** Shared requirement #7 (cost tracked, budget guard) does
  not apply to this system — it makes no model calls. Declaring that is more
  useful than inventing a token counter to tick a box.
- **No real database, no Redis, no CDN.** All three are listed with their
  consequences in the README's limitations section, not buried.

## What I would do next

1. Swap the file store for Postgres — the repository layer already isolates it,
   so it is one file plus real SQL migrations.
2. Move the rate limiter to Redis so it survives a restart and works across
   instances.
3. A minified, content-hashed production bundle (`widget.<hash>.js`) instead of
   the hand-bumped `v1`.
4. Double opt-in plus GDPR export/delete — the lead model already carries
   everything those need.
