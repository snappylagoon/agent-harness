# Webhooks

The `webhooks` package (`packages/webhooks`) has two halves. **Outbound** sends bus events to HTTPS endpoints; **inbound** (see "Inbound webhooks" below) takes a signed `POST` from another system and publishes it on the bus. Design: docs/specs/EVENT_BUS_PLAN.md, section 3.7. It is a library over the `IWebhookStore` port (`webhook_subscriptions`, `webhook_deliveries`, `webhook_inbound_hooks`, `webhook_seen_ids`), a `Bus` and a secret port; the host wires the real ones.

## Outbound webhooks

## Subscriptions

A subscription is a URL plus a list of event type patterns (`session.*`, `turn.ended`, `**`; see [EVENT_BUS.md](EVENT_BUS.md)). `WebhookService.create` validates the URL, generates the signing secret (`whsec_` + base64 of 32 random bytes), stores it as the secret `webhook-<id>` and keeps only the reference (`secret:db:webhook-<id>`) in the record. The secret is returned once, by `create`.

Each enabled subscription runs a durable bus consumer named `webhook:<id>` with the subscription's patterns as filter, started by `start()`, and stopped by `stop()`, `update` and `remove`. A new subscription sees new events only. Events whose source starts with `webhook:` are never delivered (loop guard), and a subscription does not receive its own `webhook.delivery_failed` events. The payload carries ids and small state only, never message text or tool output.

## The request

`POST <url>` with a JSON body (the event envelope in wire shape: `seq`, `id`, `type`, `source`, `subject`, `time`, `data`) and the headers of [Standard Webhooks](https://www.standardwebhooks.com):

| Header | Value |
|---|---|
| `content-type` | `application/json` |
| `webhook-id` | the event id (the same on every retry: de-duplicate on it) |
| `webhook-timestamp` | unix seconds when this attempt was signed |
| `webhook-signature` | `v1,` + base64(HMAC-SHA256(key, `<id>.<timestamp>.<body>`)) |

The key is the base64-decoded part of the secret after `whsec_`. A 2xx answer is success. Any other status, a timeout (10 s), a network error or a 3xx (redirects are never followed) is a failure. `webhooks.test` sends a signed ping of type `webhook.test` once, with no retry.

Verifying on the receiving side:

```ts
import { verify } from "@agent-harness/webhooks";

const ok = await verify({
  secret: process.env.WEBHOOK_SECRET!, // whsec_...
  id: request.headers.get("webhook-id")!,
  timestamp: request.headers.get("webhook-timestamp")!,
  signature: request.headers.get("webhook-signature")!,
  body: await request.text(), // the raw body, before any JSON parsing
}); // also checks the timestamp is within 5 minutes
```

## Retry

A failed attempt is retried by the bus consumer on this schedule (each wait has +-20 % jitter). The seventh failure parks the event in `event_dead_letters` and publishes `webhook.delivery_failed` (`subscription_id`, `seq`, `attempts`; source `plugin:webhooks`, subject the subscription id).

| After attempt | 1 | 2 | 3 | 4 | 5 | 6 |
|---|---|---|---|---|---|---|
| Wait | 5 s | 30 s | 5 min | 30 min | 2 h | 6 h |

## Delivery log

Every attempt writes a `webhook_deliveries` row: attempt number, status (`pending`, `delivered`, `failed`, `dead`), HTTP status, duration, error text (never the response body) and, for a failed attempt, `next_attempt_at`. The log keeps the newest 1000 rows per subscription. A redelivery of an event that was already delivered is skipped: before sending, the consumer looks for a `delivered` row with the same event id among the newest 1000 rows of the subscription (the whole log), so it holds across a restart or a handover (the bus is at-least-once). Every request carries the event id as `webhook-id`, so a receiver can dedupe the one case this cannot cover (a crash between the HTTP call and the log write).

## Auto-disable

The first failure of a run stores `first_failure_at`; a success clears it. When a failure happens more than 24 hours after `first_failure_at`, the subscription is set to `enabled = false` with a `disabled_reason`, its consumer stops, and `webhook.delivery_failed` is published (the notifications package turns it into a notice). Enabling it again clears the run.

## SSRF rules

`assertPublicUrl` runs on create, on update and again right before every send:

- `https` only; `http` only to a loopback address, and only when the host sets the `allowHttpLoopback` option. Loopback is refused otherwise.
- No user info (`https://user:pw@host`).
- The host is resolved and EVERY address must be public. Refused: 10/8, 172.16/12, 192.168/16, 127/8, 0/8, 169.254/16 (cloud metadata), 100.64/10, 192.0.0/24, documentation ranges, 198.18/15, multicast and reserved; IPv6 `::`, `::1`, `fc00::/7` (includes `fd00:ec2::254`), `fe80::/10`, `ff00::/8`, and IPv4 inside `::ffff:` and `64:ff9b::/96` addresses, which are checked as IPv4. Decimal, hex and octal spellings of IPv4 are normalised by the URL parser first.
- Bun's `fetch` cannot pin the connection to the address that was checked, so the host is re-resolved and re-checked immediately before connecting and redirects are refused. A DNS answer that changes in that short window is not covered.

## On the host and on the wire

The host (`packages/host/src/methods/Webhooks.ts`) mounts the package: one `WebhookService` per host over its bus, its webhook store and its encrypted secret store. It is made at first use or at `start()`, starts a consumer `webhook:<id>` for every enabled subscription, and is stopped on `dispose` before the bus closes, so subscriptions deliver while the host runs. The signing secret is stored as the tenant secret `webhook-<id>` (`secret:db:webhook-<id>`); the host needs the `secrets` option and a master key (docs/SECRETS_STORE.md), otherwise `webhooks.create` is refused `secret_store_unavailable`. Only `secret_ref` is ever in a record or on the wire.

| Method | Scope | Params | Result |
|---|---|---|---|
| `webhooks.create` | `webhooks:write` | `url`, `event_types[]`, `enabled?` | `subscription`, `secret` (shown once) |
| `webhooks.list` | `webhooks:read` | none | `subscriptions[]` |
| `webhooks.update` | `webhooks:write` | `id`, `url?`, `event_types?`, `enabled?` | `subscription` (enabling clears `disabled_reason`) |
| `webhooks.delete` | `webhooks:write` | `id` | `{}` (also the secret and the delivery log) |
| `webhooks.test` | `webhooks:write` | `id` | `delivery` of one signed `webhook.test` ping, no retry |
| `webhooks.deliveries` | `webhooks:read` | `id`, `after?`, `limit?` (default 50) | `deliveries[]` newest first, `next` while more remain |

Errors: `webhook_not_found`, and `webhook_url_invalid` for any refusal of the SSRF guard. REST lives under `/api/v1/harness/webhooks` (docs/API_SERVER.md); the CLI is `agha webhooks`.

### Host option

`createHost({ webhooks: { allowHttpLoopback: true } })` lets a subscription use `http://` to a loopback address (default false: `https` to public addresses only). It is meant for development and tests; see docs/CONFIGURATION.md. `fetch`, `resolver`, `now`, `random` and `consumerOptions` are test seams of the same option.

### Failure alerts

When an event is parked as a dead letter, or a subscription is switched off after more than a day of failures, the service publishes the bus event `webhook.delivery_failed`. It records the subscription tenant in event data: admitted callers of that Host can read it with `events.subscribe` or `events.read` ([EVENT_BUS.md](EVENT_BUS.md)). The notification rules ([NOTIFICATIONS.md](NOTIFICATIONS.md)) cover turn events only, so it is not an inbox row.

## Inbound webhooks

`POST /api/v1/hooks/<name>` lets another system put an event on the bus. It is the one route of the API with no bearer token: the signature of the body is the authentication. Every other route keeps its auth.

### The hook record

A hook is a row of `webhook_inbound_hooks`: `name` (lower case letters, digits, `_` and `-`, 1 to 64), `secret_ref` (`secret:db:webhook-in-<name>`, never the secret), `event_type` (always `external.<name>.received`, built by `externalEventType`), `enabled` and `created_at`. A disabled or unknown hook answers 404. Create one, and read its secret once, with `webhooks.inbound_create` (`agha webhooks inbound add <name>`); the secret has the same form as an outbound one (`whsec_` + base64 of 32 random bytes) and is not shown again.

### The request

| Header | Value |
|---|---|
| `webhook-id` | a unique id of this delivery, chosen by the sender and reused on a retry |
| `webhook-timestamp` | unix seconds when the request was signed |
| `webhook-signature` | `v1,` + base64(HMAC-SHA256(key, `<id>.<timestamp>.<body>`)), the same scheme as outbound; the key is the base64-decoded part of the secret after `whsec_` |

A sender with Web Crypto:

```ts
const secret = process.env.HOOK_SECRET!; // whsec_...
const body = JSON.stringify({ build_id: "b-42", state: "passed" });
const id = crypto.randomUUID();
const timestamp = String(Math.floor(Date.now() / 1000));
const raw = Uint8Array.from(atob(secret.slice("whsec_".length)), (c) => c.charCodeAt(0));
const key = await crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${timestamp}.${body}`));
const signature = `v1,${btoa(String.fromCharCode(...new Uint8Array(mac)))}`;
await fetch("https://host.example/api/v1/hooks/ci", {
  method: "POST",
  headers: { "content-type": "application/json", "webhook-id": id, "webhook-timestamp": timestamp, "webhook-signature": signature },
  body,
});
```

### Answers

| Status | When |
|---|---|
| 202 | accepted: the event was published (`{ "ok": true }`) |
| 401 | a header is missing, the signature does not match, or the timestamp is more than 5 minutes from the server clock (either way) |
| 404 | no such hook, or it is disabled |
| 409 | this `webhook-id` was delivered before for this hook (a replay, or a retry that already succeeded) |
| 413 | the body is larger than 64 KB (65536 bytes); the read stops there and the body is never parsed |

An error answer is `{ "ok": false, "error": { "code", "message" } }`. Any method other than `POST` on a hook is 405.

### Replay protection

The signature and the 5 minute window (`DEFAULT_TOLERANCE_SECONDS`, 300 s) are checked first, so a forger cannot burn ids. Then the `webhook-id` is stored in `webhook_seen_ids` (unique per `hook` and `webhook_id`, with `seen_at` and `expires_at`). An id is remembered for 24 hours (`INBOUND_SEEN_TTL_MS`, far longer than twice the window, so a replay inside the window is always caught); expired rows are purged on the next delivery. Removing a hook deletes its ids.

### The event

The accepted body is published as `external.<name>.received`, source `webhook:<name>`, no subject. `data` is the parsed JSON object, or `{ "raw": "<text>" }` when the body is not a JSON object. The 64 KB cap bounds the payload, so a hook is a way to pass small state; the secret never enters the event. The source prefix `webhook:` is the loop guard: outbound subscriptions never deliver events of that source, so an inbound event is not sent back out. The raw body carries no producer-attested tenant authority, so client `events.read` / `events.subscribe` views withhold `external.*` events, even when the body contains a `tenant` field. Internal hook consumers still receive the original body on the bus.

### Methods and CLI

| Method | Scope | Params | Result |
|---|---|---|---|
| `webhooks.inbound_create` | `webhooks:write` | `name`, `enabled?` | `hook`, `secret` (shown once) |
| `webhooks.inbound_list` | `webhooks:read` | none | `hooks[]`, oldest first |
| `webhooks.inbound_delete` | `webhooks:write` | `name` | `{}` (also the secret and the seen ids) |

REST: `POST` and `GET` `/api/v1/harness/webhooks/inbound`, `DELETE` `/api/v1/harness/webhooks/inbound/{name}`. Errors: `inbound_hook_invalid` (bad name), `inbound_hook_exists`, `inbound_hook_not_found`. The secret is a tenant secret `webhook-in-<name>`, so it needs the `secrets` option and a master key like an outbound one. CLI: `agha webhooks inbound ls|add|rm` (`add` prints the secret once, `--disabled` makes the hook switched off; `rm` asks unless `--yes`). The host method `receiveWebhook` is what the API route calls.

## Host transaction ownership

The host webhook store settles each repository port call through the existing host unit-of-work boundary before the service starts a consumer, publishes an event or performs delivery. Startup and signature checks leave no raw shared transaction open for the event bus to commit later. Subscription, delivery and inbound APIs retain their existing behavior.
