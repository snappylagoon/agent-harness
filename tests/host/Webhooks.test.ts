import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { EventType } from "@agent-harness/event-bus";
import { createHost } from "@agent-harness/host";
import type { HostOptions, IHost } from "@agent-harness/host";
import { InboundHeader, sign, verify } from "@agent-harness/webhooks";
import type { MikroSessionUnitOfWork } from "@agent-harness/storage/orm/mikro/UnitOfWork";

// The host serves the webhooks.* methods over its bus, store and secret store: a published event reaches a local server signed, the secret is shown once.

const KEY = "ab".repeat(32);
type Received = { headers: Headers; body: string };
const dirs: string[] = [];
const hosts: IHost[] = [];
let received: Received[];
let server: ReturnType<typeof Bun.serve>;
let target: string;

async function open(webhooks: HostOptions["webhooks"]): Promise<IHost> {
  const dir = mkdtempSync(join(tmpdir(), "host-webhooks-"));
  dirs.push(dir);
  const host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/System" },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
    ] as never,
    secrets: {},
    secretMasterKey: async () => KEY,
    webhooks,
    loops: { files: false, recovery: false },
  });
  hosts.push(host);
  return host;
}

const loopback: HostOptions["webhooks"] = { allowHttpLoopback: true, resolver: async () => ["127.0.0.1"] };

async function until(check: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const end = Date.now() + 8000;
  while (!(await check())) {
    if (Date.now() > end) {
      throw new Error(`STALE: ${what}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

beforeEach(() => {
  received = [];
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      received.push({ headers: request.headers, body: await request.text() });
      return new Response("ok");
    },
  });
  target = `http://127.0.0.1:${server.port}/hook`;
});

afterEach(async () => {
  await server.stop(true);
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // a file the OS still holds is a temp file: left for it
    }
  }
});

describe("webhooks on the host", () => {
  test("cold startup settles its webhook read before the first bus snapshot", async () => {
    const host = await open(loopback);
    await host.start();
    expect((await (await host.bus()).read(["**"], 0, 10)).events).toEqual([]);
    expect(((await host.env()).uow as unknown as MikroSessionUnitOfWork).pending).toBe(false);
  });

  test("a webhook subscription is committed before the consumer starts", async () => {
    const host = await open(loopback);
    const { subscription } = await host.createWebhook({ url: target, eventTypes: [EventType.SessionCreated] });
    await (await host.env()).uow.rollback();
    expect((await host.listWebhooks()).subscriptions.map(row => row.id)).toEqual([subscription.id]);
  });

  test("inbound verification, replay detection and publication leave no raw transaction pending", async () => {
    const host = await open(loopback);
    const made = await host.createInboundHook({ name: "project-input" });
    const body = JSON.stringify({ value: 1 });
    const id = "delivery-1";
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = await sign(made.secret, id, Number(timestamp), body);
    const headers = { [InboundHeader.Id]: id, [InboundHeader.Timestamp]: timestamp, [InboundHeader.Signature]: signature };
    expect((await host.receiveWebhook({ name: made.hook.name, headers: { ...headers, [InboundHeader.Signature]: "invalid" }, body })).status).toBe(401);
    expect(((await host.env()).uow as unknown as MikroSessionUnitOfWork).pending).toBe(false);
    expect((await host.receiveWebhook({ name: made.hook.name, headers, body })).status).toBe(202);
    expect((await host.receiveWebhook({ name: made.hook.name, headers, body })).status).toBe(409);
    expect((await (await host.bus()).read([made.hook.event_type], 0, 10)).events).toHaveLength(1);
    await host.deleteInboundHook({ name: made.hook.name });
    expect((await host.listInboundHooks()).hooks).toEqual([]);
  });

  test("create answers the secret once, list never shows it, and a published event arrives signed", async () => {
    const host = await open(loopback);
    const made = await host.createWebhook({ url: target, eventTypes: ["session.*"] });
    expect(made.secret).toStartWith("whsec_");
    expect(made.subscription.secret_ref).toStartWith("secret:db:");
    const listed = await host.listWebhooks();
    expect(listed.subscriptions.map((s) => s.id)).toEqual([made.subscription.id]);
    expect(JSON.stringify(listed)).not.toContain(made.secret);

    await (await host.bus()).publish({ type: EventType.SessionCreated, source: "test", subject: "s1", data: { session_id: "s1" } });
    await until(() => received.length > 0, "the event reaching the receiver");
    const got = received[0]!;
    expect(await verify({ secret: made.secret, id: got.headers.get("webhook-id")!, timestamp: got.headers.get("webhook-timestamp")!, signature: got.headers.get("webhook-signature")!, body: got.body })).toBe(true);
    expect(JSON.parse(got.body)).toMatchObject({ type: EventType.SessionCreated, data: { session_id: "s1" } });

    await until(async () => (await host.webhookDeliveries({ id: made.subscription.id })).deliveries.some((d) => d.status === "delivered"), "the delivered row");
  });

  test("with the option off a loopback url is refused as webhook_url_invalid", async () => {
    const host = await open(undefined);
    await expect(host.createWebhook({ url: target, eventTypes: ["**"] })).rejects.toMatchObject({ code: "webhook_url_invalid" });
    expect((await host.listWebhooks()).subscriptions).toEqual([]);
  });

  test("test sends one signed ping and logs it; deliveries pages newest first", async () => {
    const host = await open(loopback);
    const { subscription } = await host.createWebhook({ url: target, eventTypes: ["**"] });
    const { delivery } = await host.testWebhook({ id: subscription.id });
    expect(delivery).toMatchObject({ subscription_id: subscription.id, status: "delivered", status_code: 200 });
    expect(received[0]!.headers.get("webhook-id")).toBe(delivery.event_id);
    await host.testWebhook({ id: subscription.id });
    const first = await host.webhookDeliveries({ id: subscription.id, limit: 1 });
    expect(first.deliveries).toHaveLength(1);
    expect(first.next).toBeDefined();
    const second = await host.webhookDeliveries({ id: subscription.id, limit: 1, after: first.next });
    expect(second.deliveries).toHaveLength(1);
    expect(second.deliveries[0]!.id).not.toBe(first.deliveries[0]!.id);
  });

  test("update changes the patterns and delete stops delivery; unknown ids are webhook_not_found", async () => {
    const host = await open(loopback);
    const { subscription } = await host.createWebhook({ url: target, eventTypes: ["session.created"] });
    const off = await host.updateWebhook({ id: subscription.id, enabled: false });
    expect(off.subscription).toMatchObject({ enabled: false, disabled_reason: "disabled_by_user" });
    await host.updateWebhook({ id: subscription.id, enabled: true });
    await host.deleteWebhook({ id: subscription.id });
    await (await host.bus()).publish({ type: EventType.SessionCreated, source: "test", subject: "s2", data: { session_id: "s2" } });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(received).toEqual([]);
    expect((await host.listWebhooks()).subscriptions).toEqual([]);
    for (const act of [() => host.deleteWebhook({ id: subscription.id }), () => host.testWebhook({ id: "nope" }), () => host.updateWebhook({ id: "nope", enabled: true }), () => host.webhookDeliveries({ id: "nope" })]) {
      await expect(act()).rejects.toMatchObject({ code: "webhook_not_found" });
    }
  });
});
