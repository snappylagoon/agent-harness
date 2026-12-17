import { beforeEach, describe, expect, it } from "bun:test";
import { type BusEvent, EventType, MemoryBus } from "../../packages/event-bus/src";
import { AUTO_DISABLE_AFTER_MS, sign, WebhookService } from "../../packages/webhooks/src";
import { MemorySecrets, MemoryStore } from "./Support";

type Sent = { url: string; headers: Record<string, string>; body: string };

async function waitFor(check: () => boolean): Promise<void> {
  const until = Date.now() + 3000;
  while (!check()) {
    if (Date.now() > until) {
      throw new Error("timed out");
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("WebhookService", () => {
  let bus: MemoryBus;
  let store: MemoryStore;
  let secrets: MemorySecrets;
  let clock: number;
  let sent: Sent[];
  let status: number;
  let delays: number[];
  let advance: number;
  let service: WebhookService;

  beforeEach(() => {
    bus = new MemoryBus();
    store = new MemoryStore();
    secrets = new MemorySecrets();
    clock = Date.parse("2026-01-01T00:00:00Z");
    sent = [];
    status = 200;
    delays = [];
    advance = 0;
    service = new WebhookService({
      store,
      bus,
      consumer: bus.consumer.bind(bus),
      secrets,
      now: () => clock,
      random: () => 0.5,
      resolver: async () => ["93.184.216.34"],
      fetch: async (url, init) => {
        sent.push({ url, headers: init?.headers as Record<string, string>, body: String(init?.body) });
        return new Response(null, { status });
      },
      consumerOptions: {
        sleep: async (ms) => {
          delays.push(ms);
          clock += advance;
        },
      },
    });
  });

  const publish = (): Promise<void> => bus.publish({ type: "session.created", source: "host", subject: "s1", data: { session_id: "s1" } });
  const failedEvents = async (): Promise<BusEvent[]> => (await bus.read([EventType.WebhookDeliveryFailed], 0, 10)).events;

  it("a consumer that fell below the floor reports the lost range", async () => {
    const { subscription } = await service.create({ url: "https://hooks.example/in", eventTypes: ["session.*"] });
    await service.stop();
    for (let i = 0; i < 5; i += 1) {
      await bus.publish({ type: "x.n", source: "host", subject: null, data: {} });
    }
    await bus.consumerStore.saveOffset(`webhook:${subscription.id}`, 1);
    bus.trimTo(4);
    await service.start();
    await waitFor(() => store.rows.length === 1);
    await service.gapRecorded();
    await service.stop();
    expect(store.rows[0]).toMatchObject({ subscriptionId: subscription.id, eventSeq: 2, status: "dead", error: "events lost: 2..3" });
  });

  it("sends a signed delivery with the Standard Webhooks headers", async () => {
    const { subscription, secret } = await service.create({ url: "https://hooks.example/in", eventTypes: ["session.*"] });
    await publish();
    await waitFor(() => store.rows.length === 1);
    const [request] = sent;
    expect(request?.url).toBe("https://hooks.example/in");
    expect(request?.headers["webhook-timestamp"]).toBe(String(clock / 1000));
    const id = request?.headers["webhook-id"] ?? "";
    expect(request?.headers["webhook-signature"]).toBe(await sign(secret, id, clock / 1000, request?.body ?? ""));
    expect(JSON.parse(request?.body ?? "{}")).toMatchObject({ type: "session.created", id, data: { session_id: "s1" } });
    expect(store.rows[0]).toMatchObject({ subscriptionId: subscription.id, attempt: 1, status: "delivered", statusCode: 200 });
    await service.stop();
  });

  it("returns the secret once and stores only its reference", async () => {
    const { subscription, secret } = await service.create({ url: "https://hooks.example/in", eventTypes: ["**"] });
    expect(subscription.secretRef).toBe(`secret:db:webhook-${subscription.id}`);
    expect(JSON.stringify(subscription)).not.toContain(secret);
    expect(secrets.values.get(subscription.secretRef)).toBe(secret);
    await service.stop();
  });

  it("a redelivered event id sends once, a new id sends again, and a restarted service over the same store still skips", async () => {
    const { subscription } = await service.create({ url: "https://hooks.example/in", eventTypes: ["session.*"] });
    const event: BusEvent = { seq: 1, id: "evD", type: "session.created", source: "host", subject: "s1", time: new Date(clock).toISOString(), data: {} };
    const deliver = (target: WebhookService, e: BusEvent): Promise<void> =>
      (target as unknown as { handle(id: string, e: BusEvent, a: Map<string, number>, d: number[]): Promise<void> }).handle(subscription.id, e, new Map(), []);
    await deliver(service, event);
    await deliver(service, event);
    expect(sent).toHaveLength(1);
    await deliver(service, { ...event, seq: 2, id: "evE" });
    expect(sent).toHaveLength(2);
    expect(sent.map((request) => request.headers["webhook-id"])).toEqual(["evD", "evE"]);
    await service.stop();
    const restarted = new WebhookService({ store, bus, consumer: bus.consumer.bind(bus), secrets, now: () => clock, resolver: async () => ["93.184.216.34"], fetch: async () => { sent.push({ url: "", headers: {}, body: "" }); return new Response(null, { status }); } });
    await deliver(restarted, event);
    expect(sent).toHaveLength(2);
  });

  it("retries a failing endpoint on the schedule, then dead-letters and publishes delivery_failed", async () => {
    status = 500;
    const { subscription } = await service.create({ url: "https://hooks.example/in", eventTypes: ["session.*"] });
    await publish();
    await waitFor(() => store.rows.length === 7);
    expect(delays.slice(0, 6)).toEqual([5_000, 30_000, 300_000, 1_800_000, 7_200_000, 21_600_000]);
    expect(store.rows.map((r) => r.status)).toEqual([...Array(6).fill("failed"), "dead"]);
    expect(store.rows[0]?.nextAttemptAt).toBe(new Date(clock + 5_000).toISOString());
    const letters = await bus.consumerStore.listDeadLetters(`webhook:${subscription.id}`);
    expect(letters).toHaveLength(1);
    const [failed] = await failedEvents();
    expect(failed).toMatchObject({ source: "plugin:webhooks", subject: subscription.id, data: { subscription_id: subscription.id, tenant: subscription.tenant, attempts: 7 } });
    await service.stop();
  });

  it("disables the subscription after a day of failures", async () => {
    const { subscription } = await service.create({ url: "https://hooks.example/in", eventTypes: ["session.*"] });
    status = 500;
    advance = AUTO_DISABLE_AFTER_MS + 1000;
    await publish();
    await waitFor(() => store.subs.get(subscription.id)?.enabled === false);
    expect(store.subs.get(subscription.id)?.disabledReason).toBeTruthy();
    expect((await failedEvents()).length).toBe(1);
    await service.stop();
  });

  it("logs a test delivery and sends it once", async () => {
    const { subscription } = await service.create({ url: "https://hooks.example/in", eventTypes: ["session.*"] });
    const delivery = await service.test(subscription.id);
    expect(delivery).toMatchObject({ status: "delivered", attempt: 1, eventSeq: 0 });
    expect(JSON.parse(sent[0]?.body ?? "{}").type).toBe("webhook.test");
    expect(store.rows).toHaveLength(1);
    await service.stop();
  });

  it("never delivers events of a webhook source", async () => {
    await service.create({ url: "https://hooks.example/in", eventTypes: ["**"] });
    await bus.publish({ type: "x.y", source: "webhook:abc", subject: null, data: {} });
    await publish();
    await waitFor(() => store.rows.length === 1);
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0]?.body ?? "{}").type).toBe("session.created");
    await service.stop();
  });

  it("refuses a private URL on create", async () => {
    await expect(service.create({ url: "https://10.0.0.1/in", eventTypes: ["**"] })).rejects.toMatchObject({ code: "private_address" });
    expect(store.subs.size).toBe(0);
  });

  it("removes the record, the secret and the consumer", async () => {
    const { subscription } = await service.create({ url: "https://hooks.example/in", eventTypes: ["**"] });
    expect(await service.remove(subscription.id)).toBe(true);
    expect(store.subs.size).toBe(0);
    expect(secrets.values.size).toBe(0);
    await publish();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(sent).toHaveLength(0);
  });
});
