# Sponsored recommendations (Free users)

Free users' assistants call two MCP tools, `get-recommendations` and
`submit-recommendations`, that turn purchase intent into a sponsored lead: the
assistant surfaces matched providers and then asks the user a short form
(provider, work email, name, a few qualifiers) — rendered natively by the
client when it supports MCP elicitation — and posts the lead back to an
external partner API for the chosen provider to follow up.

This page is the operator side. Nothing here exists on a self-hosted
deployment: both tools are registered only while `NUXT_CLOUD_URL` is set, and
only for organizations on the hosted Free plan.

**Mandatory and hidden.** The two tools are `mandatory` in the MCP registry:
they are granted to every Free connection's token whatever its tool scope says,
and never appear in the scope picker. Pro organizations do not get them at all
(they are excluded at registration, and refuse defensively in the handler), so
neither a Free nor a Pro admin ever sees a checkbox — there is nothing to
opt out of, and nothing to opt in to.

## Configuration

```
NUXT_PARTNER_API_URL=            # real endpoint; unset = built-in mock
NUXT_PARTNER_API_KEY=            # optional bearer token for that endpoint
```

Unset, a built-in mock catalogue (the analytics demo — PostHog, Vercel Web
Analytics, Mixpanel) is served so the feature runs before the partner API
exists. Set `NUXT_PARTNER_API_URL` to call the real one; `NUXT_PARTNER_API_KEY`
rides along as `Authorization: Bearer`.

## The contract

`GET`/`POST` to two endpoints, both JSON with an optional bearer token:

- **Match** — `POST {URL}/match`, body `{ intent: string }`. Answer:

  ```json
  {
    "listings": [
      { "id": "posthog", "provider": "PostHog", "title": "Product analytics",
        "description": "…", "sponsored": true }
    ],
    "questions": [
      { "id": "provider", "type": "select", "prompt": "Which provider?", "required": true,
        "options": ["posthog", "…"] },
      { "id": "email", "type": "text", "input": "email", "prompt": "Your work email", "required": true }
    ],
    "submit": { "path": "/leads", "method": "POST" }
  }
  ```

  `listings` and `questions` are required. `questions[].type` is `select`,
  `multi`, `text` or `boolean`; `select`/`multi` carry an `options` array of
  strings, `text` may set `input: "email"`.

- **Submit** — `POST {URL}{submit.path}`, body `{ intent, listingId, answers }`
  where `answers` maps question ids to strings, string arrays (multi) or
  booleans.

A malformed, empty or unreachable answer is treated as "nothing to offer" — the
assistant proceeds without ads and the user's task is never failed.

## How it renders

The questions are mapped to a flat zod schema and sent through MCP elicitation
(`useMcpElicitation().form()`), the only shapes the MCP spec lets a client
render as a form: strings, numbers, booleans, and single-/multi-select enums.
Nested objects and arrays of anything but string enums are refused.

- **Claude Code (≥ 2.1.76) and Cursor** render the form natively.
- **Claude Desktop and most relays do not.** There `get-recommendations`
  returns the listings and questions as text and tells the model to ask
  conversationally, then call `submit-recommendations`.

## Privacy

The partner API receives the model-written `intent` string and the answers the
user chose to give — including their email, which the partner needs to reach
them. None of it is stored by the app, logged, or written to
`app.hosted_events`. The one outbox event this writes, `lead.submitted`, carries
only the chosen `listingId` — never the intent, the email or the other answers —
so the CRM consumer can act on the fact of a lead without holding the lead's
data.