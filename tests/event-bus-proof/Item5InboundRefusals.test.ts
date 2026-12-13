import { describe, expect, it } from "bun:test";

import { generateSecret, sign, verify } from "@agent-harness/webhooks";

// Done-when item 5 of docs/specs/EVENT_BUS_PLAN.md: a wrong secret and a stale timestamp are refused by the check the inbound endpoint uses.

const NOW = 1_800_000_000;
const BODY = '{"n":1}';
const RIGHT = generateSecret();
const OTHER = generateSecret();

describe("the signature check of the inbound endpoint", () => {
  const cases = [
    { name: "a wrong secret", secret: OTHER, timestamp: NOW, ok: false },
    { name: "a stale timestamp", secret: RIGHT, timestamp: NOW - 301, ok: false },
    { name: "the right secret and a fresh timestamp", secret: RIGHT, timestamp: NOW, ok: true },
  ];
  it.each(cases)("item 5: $name is verified as $ok", async ({ secret, timestamp, ok }) => {
    const signature = await sign(secret, "msg_1", timestamp, BODY);
    expect(await verify({ secret: RIGHT, id: "msg_1", timestamp: String(timestamp), body: BODY, signature, nowSeconds: NOW })).toBe(ok);
  });
});
