import { beforeEach, describe, expect, it } from "bun:test";
import { externalEventType, MemoryBus } from "../../packages/event-bus/src";
import {
  INBOUND_MAX_BODY_BYTES,
  INBOUND_SEEN_TTL_MS,
  InboundHeader,
  InboundHookExistsError,
  InboundHookNameError,
  InboundOutcome,
  InboundWebhooks,
  sign,
  WEBHOOK_SOURCE_PREFIX,
} from "../../packages/webhooks/src";
import { MemorySecrets, MemoryStore } from "./Support";

const START = Date.parse("2026-01-01T00:00:00Z");

describe("InboundWebhooks", () => {
  let bus: MemoryBus;
  let store: MemoryStore;
  let secrets: MemorySecrets;
  let clock: number;
  let inbound: InboundWebhooks;
  let secret: string;

  beforeEach(async () => {
    bus = new MemoryBus();
    store = new MemoryStore();
    secrets = new MemorySecrets();
    clock = START;
    inbound = new InboundWebhooks({ store, bus, secrets, now: () => clock });
    secret = (await inbound.create({ name: "github" })).secret;
  });

  const events = async () => (await bus.read(["**"], 0, 50)).events;

  /** A delivery signed as the sender would sign it, `at` seconds from the clock. */
  const delivery = async (body: string, over: { id?: string; at?: number; key?: string; drop?: string } = {}) => {
    const id = over.id ?? "msg_1";
    const timestamp = Math.floor(clock / 1000) + (over.at ?? 0);
    const headers: Record<string, string> = {
      [InboundHeader.Id]: id,
      [InboundHeader.Timestamp]: String(timestamp),
      [InboundHeader.Signature]: await sign(over.key ?? secret, id, timestamp, body),
    };
    if (over.drop !== undefined) {
      delete headers[over.drop];
    }
    return headers;
  };

  it("a valid delivery publishes one external event with the body as data", async () => {
    const body = JSON.stringify({ action: "opened", number: 7 });
    expect(await inbound.receive("github", await delivery(body), body)).toEqual({ outcome: InboundOutcome.Accepted, status: 202 });
    const [event, ...rest] = await events();
    expect(rest).toHaveLength(0);
    expect(event).toMatchObject({ type: externalEventType("github"), source: `${WEBHOOK_SOURCE_PREFIX}github`, subject: null, data: { action: "opened", number: 7 } });
    expect(JSON.stringify(event)).not.toContain(secret);
  });

  it("a body that is not JSON arrives as raw text, bytes or string alike", async () => {
    const body = "plain text";
    await inbound.receive("github", await delivery(body), new TextEncoder().encode(body));
    expect((await events())[0]?.data).toEqual({ raw: "plain text" });
  });

  it("the hook record keeps the secret reference, never the secret", async () => {
    const [hook] = await store.listInboundHooks();
    expect(hook).toMatchObject({ name: "github", eventType: "external.github.received", secretRef: "secret:db:webhook-in-github", enabled: true });
    expect(JSON.stringify(hook)).not.toContain(secret);
    expect(await secrets.get(hook!.secretRef)).toBe(secret);
  });

  it.each([
    ["a wrong secret", { key: "whsec_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" }, 401],
    ["a stale timestamp", { at: -400 }, 401],
    ["a future timestamp", { at: 400 }, 401],
    ["a missing signature", { drop: InboundHeader.Signature }, 401],
    ["a missing id", { drop: InboundHeader.Id }, 401],
    ["a missing timestamp", { drop: InboundHeader.Timestamp }, 401],
  ])("%s is refused with %d and publishes nothing", async (_name, over, status) => {
    const body = "{}";
    expect((await inbound.receive("github", await delivery(body, over), body)).status).toBe(status);
    expect(await events()).toHaveLength(0);
  });

  it("a forged delivery does not burn the id: the real one still gets through", async () => {
    const body = "{}";
    await inbound.receive("github", await delivery(body, { key: "whsec_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" }), body);
    expect((await inbound.receive("github", await delivery(body), body)).status).toBe(202);
  });

  it("a repeated webhook-id is 409 with no second event, until the TTL passes", async () => {
    const body = "{}";
    expect((await inbound.receive("github", await delivery(body), body)).status).toBe(202);
    expect(await inbound.receive("github", await delivery(body), body)).toEqual({ outcome: InboundOutcome.Repeated, status: 409 });
    expect(await events()).toHaveLength(1);
    clock += INBOUND_SEEN_TTL_MS + 1000;
    expect((await inbound.receive("github", await delivery(body), body)).status).toBe(202);
    expect(await events()).toHaveLength(2);
  });

  it("the same id on another hook is not a repeat", async () => {
    const other = (await inbound.create({ name: "stripe" })).secret;
    const body = "{}";
    await inbound.receive("github", await delivery(body), body);
    expect((await inbound.receive("stripe", await delivery(body, { key: other }), body)).status).toBe(202);
  });

  it("a body over the cap is 413, exactly the cap is taken", async () => {
    const big = "x".repeat(INBOUND_MAX_BODY_BYTES + 1);
    expect((await inbound.receive("github", await delivery(big), big)).status).toBe(413);
    const edge = "x".repeat(INBOUND_MAX_BODY_BYTES);
    expect((await inbound.receive("github", await delivery(edge), edge)).status).toBe(202);
  });

  it("an unknown or disabled hook is 404", async () => {
    const body = "{}";
    expect((await inbound.receive("nope", await delivery(body), body)).status).toBe(404);
    await store.updateInboundHook("github", { enabled: false });
    expect((await inbound.receive("github", await delivery(body), body)).status).toBe(404);
  });

  it("create refuses a bad or taken name; remove drops the record and the secret", async () => {
    await expect(inbound.create({ name: "Bad Name" })).rejects.toBeInstanceOf(InboundHookNameError);
    await expect(inbound.create({ name: "github" })).rejects.toBeInstanceOf(InboundHookExistsError);
    expect(await inbound.remove("github")).toBe(true);
    expect(await inbound.remove("github")).toBe(false);
    expect(secrets.values.size).toBe(0);
    expect(await inbound.list()).toEqual([]);
  });
});
