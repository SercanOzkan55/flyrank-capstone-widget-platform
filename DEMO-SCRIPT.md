# DEMO-SCRIPT.md — the six minutes

Rehearsed twice, start to finish. The point of the demo is not the happy path;
it is the three failures handled gracefully in the last two minutes.

## Before you start

```bash
npm install && cp .env.example .env && npm run seed && npm start
```

Two browser tabs, one terminal:

| Tab | URL |
|---|---|
| Owner dashboard | <http://localhost:3000> — paste `demo_key_tenant_a`, press **Load** |
| "Customer website" | <http://localhost:5500> |

Say the framing line first:

> "Two origins. Port 3000 is my platform. Port 5500 is a customer's website —
> a plain HTML file I serve separately, so every request the widget makes is
> cross-origin. That is the whole difficulty of this capstone in one sentence."

---

## 1 · Create a widget, show the snippet · 45s

```bash
curl -s -X POST http://localhost:3000/api/widgets \
  -H "Authorization: Bearer demo_key_tenant_a" -H "Content-Type: application/json" \
  -d '{"type":"signup_form","title":"Live demo signup",
       "fields":[{"name":"email","label":"Email","type":"email","required":true,"maxLength":160}],
       "allowedOrigins":["http://localhost:5500"]}' | python -m json.tool
```

Point at `embedSnippet` in the response:

> "That single line is the product. Everything else — config, rendering,
> submission wiring — flows from it."

Then show the same widgets on the dashboard, with their snippets.

## 2 · The widget appears on a page you did not build · 40s

Switch to <http://localhost:5500>. The form is already there.

> "This page has no idea what my platform is. It has one script tag. The widget
> fetched its config cross-origin and drew itself."

Open devtools → Network → the `config` request, and point at
`Access-Control-Allow-Origin: http://localhost:5500` and `Cache-Control: max-age=60`.

## 3 · Submit, and watch the lead land enriched · 45s

Fill the form, submit. Then switch to the dashboard and press **Refresh**.

> "Stored, linked to the right widget and tenant, and enriched: city and country
> resolved from the IP. The dashboard also shows which address was looked up —
> on localhost the visitor is `::1`, so `DEMO_VISITOR_IP` stands in. I did not
> want the demo to lie about that."

## 4 · Now attack yourself · 90s

**Invalid payload → 400, never 500:**

```bash
curl -s -X POST http://localhost:3000/public/submissions \
  -H "Content-Type: application/json" -H "Origin: http://localhost:5500" \
  -d '{"widgetId":"wgt_demo_signup","data":{"name":"A","email":"nope"}}'
```

**Disallowed origin → 403 with no `Access-Control-Allow-Origin`:**

```bash
curl -s -i -X POST http://localhost:3000/public/submissions \
  -H "Content-Type: application/json" -H "Origin: http://evil.example.com" \
  -d '{"widgetId":"wgt_demo_signup","data":{"name":"A","email":"a@b.com"}}' | head -8
```

> "The status code matters less than the missing header. Even if the attacker
> ignores my 403, the browser will not hand them the response."

**A burst → 429, and the service stays up:**

```bash
for i in $(seq 1 25); do
  curl -s -o /dev/null -w "%{http_code} " -X POST http://localhost:3000/public/submissions \
    -H "Content-Type: application/json" -H "X-Forwarded-For: 203.0.113.9" \
    -d '{"widgetId":"wgt_demo_contact","data":{"name":"Bot","email":"bot@x.com","message":"flood"}}'
done; echo
```

Then submit the real form on the customer site again — it still works.

> "Twenty through, then 429s, and a real visitor from another IP is unaffected.
> A flood degrades the flooder, not the service."

## 5 · Kill the geo provider mid-demo · 45s

Press **Kill geo provider A** on the dashboard, submit the form again, refresh.

> "Same lead, same city — different provider. The chain fell through to B."

Press **Kill both providers**, submit once more, refresh.

> "No geo at all now — and the submission is still stored, with the reason
> recorded. Enrichment is decoration. It is never allowed to cost me a lead."

## 6 · Break the email · 40s

Press **Break the side effect**, submit the form, refresh.

> "The visitor got their success message immediately. The row is stored. The
> background job retried three times, gave up, and raised an operator alert —
> which you can see right here."

Say the sentence:

> **"Non-critical failures never break the main path."**

## 7 · Close on the dashboard · 25s

> "Submissions, per-country breakdown, spam blocked, side-effect health. My
> application accepts data from websites I do not own, and every one of the ways
> that can go wrong has a defined answer."

---

## The two questions to be ready for

**"Why is the preflight open to any origin?"**
At preflight time the browser has not said which widget it wants — there is no
body. Refusing there would produce an unhelpful console error for legitimate
customers. The allow list is enforced on the real POST, where the widget is
known, and a rejected origin gets no ACAO header, so nothing leaks either way.

**"Your store is a JSON file."**
Yes — deliberately, so a reviewer runs `npm start` and nothing else. It has
forward-only migrations and hash indexes, and only the repository layer touches
it. Swapping in Postgres means rewriting one file; no service or route changes.
The trade-off is single-process and no transactions, which I list in the README
limitations.
