/**
 * `webhooks`: the outbound webhook subscriptions of the host (docs/EVENT_BUS.md). `add` prints the signing secret once; it is never shown again.
 * `ls` and `deliveries` need the scope webhooks:read, `add`, `rm` and `test` webhooks:write. `webhooks inbound ls|add|rm` are the inbound hooks (`POST /api/v1/hooks/<name>`), with the same scopes.
 */
import { UsageError } from "../Args";
import { flag } from "../Command";
import type { Command } from "../Command";
import { orNone, renderPairs, renderTable } from "../Format";
import { confirm } from "./Mcp";

type Subscription = { id: string; url: string; eventTypes: readonly string[]; secretRef: string; enabled: boolean; disabledReason: string | null; createdAt: string };
type DeliveryOutcome = { statusCode: number | null; durationMs: number | null; error: string | null; nextAttemptAt: string | null };
type Delivery = DeliveryOutcome & { id: string; subscriptionId: string; eventSeq: number; attempt: number; status: string; createdAt: string };

const state = (s: Subscription): string => (s.enabled ? "on" : s.disabledReason === null ? "off" : `off: ${s.disabledReason}`);

const deliveryTable = (rows: readonly Delivery[]): string =>
  orNone(
    renderTable(
      ["id", "seq", "attempt", "status", "code", "ms", "next attempt", "error"],
      rows.map((d) => [d.id, String(d.eventSeq), String(d.attempt), d.status, d.statusCode === null ? "-" : String(d.statusCode), d.durationMs === null ? "-" : String(d.durationMs), d.nextAttemptAt ?? "-", d.error ?? "-"]),
    ),
    rows.length,
    "deliveries",
  );

const webhooksLs: Command = {
  path: ["webhooks", "ls"],
  summary: "The webhook subscriptions (id, url, patterns, state). Needs the scope webhooks:read",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: [],
  examples: ["agha webhooks ls"],
  async run(ctx) {
    const result = await ctx.client.webhooks.list({});
    ctx.print(result, () => orNone(renderTable(["id", "url", "types", "state"], result.subscriptions.map((s) => [s.id, s.url, s.eventTypes.join(","), state(s)])), result.subscriptions.length, "webhooks"));
  },
};

const webhooksAdd: Command = {
  path: ["webhooks", "add"],
  summary: "Subscribe a URL to the events whose type matches a pattern; the signing secret is shown once. Needs the scope webhooks:write",
  usage: "<url>",
  min: 1,
  max: 1,
  client: true,
  flags: [
    flag("type", "list", "A topic pattern: words, `*` for one word, `**` for the rest (repeatable, at least one)", { value: "<pattern>" }),
    flag("disabled", "boolean", "Make it switched off"),
  ],
  examples: ["agha webhooks add https://example.com/hook --type 'turn.*' --type approval.**"],
  async run(ctx) {
    const eventTypes = ctx.flags.list("type");
    if (eventTypes.length === 0) {
      throw new UsageError("give at least one --type <pattern>");
    }
    const created = await ctx.client.webhooks.create({ url: ctx.args[0]!, eventTypes, ...(ctx.flags.bool("disabled") ? { enabled: false } : {}) });
    ctx.print(created, () =>
      `${renderPairs([["id", created.subscription.id], ["url", created.subscription.url], ["types", created.subscription.eventTypes.join(",")], ["secret", created.secret]])}\nKeep the secret now: it is not shown again.`,
    );
  },
};

const webhooksRm: Command = {
  path: ["webhooks", "rm"],
  summary: "Remove a subscription with its secret and delivery history. Needs the scope webhooks:write",
  usage: "<id>",
  min: 1,
  max: 1,
  client: true,
  flags: [flag("yes", "boolean", "Do not ask", { short: "y" })],
  examples: ["agha webhooks rm whk_1 --yes"],
  async run(ctx) {
    await confirm(ctx, `remove webhook ${ctx.args[0]}?`, "not removed");
    await ctx.client.webhooks.delete({ id: ctx.args[0]! });
    ctx.print({}, () => `removed ${ctx.args[0]}`);
  },
};

const webhooksTest: Command = {
  path: ["webhooks", "test"],
  summary: "Send a signed webhook.test ping and show the delivery. Needs the scope webhooks:write",
  usage: "<id>",
  min: 1,
  max: 1,
  client: true,
  flags: [],
  examples: ["agha webhooks test whk_1"],
  async run(ctx) {
    const result = await ctx.client.webhooks.test({ id: ctx.args[0]! });
    ctx.print(result, () => deliveryTable([result.delivery]));
  },
};

const webhooksDeliveries: Command = {
  path: ["webhooks", "deliveries"],
  summary: "The delivery attempts of a subscription, newest first. Needs the scope webhooks:read",
  usage: "<id>",
  min: 1,
  max: 1,
  client: true,
  flags: [
    flag("limit", "number", "Deliveries per page, 1 to 200", { value: "<n>" }),
    flag("after", "string", "The `next` of the previous page", { value: "<cursor>" }),
  ],
  examples: ["agha webhooks deliveries whk_1 --limit 20"],
  async run(ctx) {
    const limit = ctx.flags.number("limit");
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 200)) {
      throw new UsageError("--limit is a whole number from 1 to 200");
    }
    const after = ctx.flags.string("after");
    const page = await ctx.client.webhooks.deliveries({ id: ctx.args[0]!, ...(limit === undefined ? {} : { limit }), ...(after === undefined ? {} : { after }) });
    ctx.print(page, () => `${deliveryTable(page.deliveries)}${page.next === undefined ? "" : `\nnext ${page.next}`}`);
  },
};

const inboundLs: Command = {
  path: ["webhooks", "inbound", "ls"],
  summary: "The inbound hooks (name, event type, state). Needs the scope webhooks:read",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: [],
  examples: ["agha webhooks inbound ls"],
  async run(ctx) {
    const result = await ctx.client.webhooks.inboundList({});
    ctx.print(result, () => orNone(renderTable(["name", "event type", "state"], result.hooks.map((h) => [h.name, h.eventType, h.enabled ? "on" : "off"])), result.hooks.length, "inbound hooks"));
  },
};

const inboundAdd: Command = {
  path: ["webhooks", "inbound", "add"],
  summary: "Open an inbound hook: POST /api/v1/hooks/<name> with a signed body publishes external.<name>.received; the signing secret is shown once. Needs the scope webhooks:write",
  usage: "<name>",
  min: 1,
  max: 1,
  client: true,
  flags: [flag("disabled", "boolean", "Make it switched off")],
  examples: ["agha webhooks inbound add github"],
  async run(ctx) {
    const created = await ctx.client.webhooks.inboundCreate({ name: ctx.args[0]!, ...(ctx.flags.bool("disabled") ? { enabled: false } : {}) });
    ctx.print(created, () =>
      `${renderPairs([["name", created.hook.name], ["event type", created.hook.eventType], ["secret", created.secret]])}\nKeep the secret now: it is not shown again.`,
    );
  },
};

const inboundRm: Command = {
  path: ["webhooks", "inbound", "rm"],
  summary: "Close an inbound hook with its secret and remembered delivery ids. Needs the scope webhooks:write",
  usage: "<name>",
  min: 1,
  max: 1,
  client: true,
  flags: [flag("yes", "boolean", "Do not ask", { short: "y" })],
  examples: ["agha webhooks inbound rm github --yes"],
  async run(ctx) {
    await confirm(ctx, `remove inbound hook ${ctx.args[0]}?`, "not removed");
    await ctx.client.webhooks.inboundDelete({ name: ctx.args[0]! });
    ctx.print({}, () => `removed ${ctx.args[0]}`);
  },
};

export const WEBHOOKS_COMMANDS: readonly Command[] = [webhooksLs, webhooksAdd, webhooksRm, webhooksTest, webhooksDeliveries, inboundLs, inboundAdd, inboundRm];
