import { UsageError } from "../Args";
import { flag } from "../Command";
import type { Command } from "../Command";
import { orNone, renderPairs, renderTable } from "../Format";
import { IN_FLAG, readJsonInput } from "../Input";

const KINDS = ["model", "provider", "link", "lab"] as const;
type Kind = (typeof KINDS)[number];

type CatalogueRow = { readonly kind: string; readonly id: string; readonly origin: string; readonly hidden: boolean; readonly enabled: boolean; readonly refused: string | null };

const state = (r: CatalogueRow): string => (r.refused !== null ? `refused: ${r.refused}` : r.hidden ? "hidden" : r.enabled ? "enabled" : "disabled");
const rowsTable = (rows: readonly CatalogueRow[]): string => renderTable(["kind", "id", "from", "state"], rows.map((r) => [r.kind, r.id, r.origin, state(r)]));

// The plain `models [address]` stays in Info.ts: the table picks the longest path, so `models catalogue ...` reaches these.
const show: Command = {
  path: ["models", "catalogue", "show"],
  summary: "The model catalogue: labs, models, providers and links, where each row comes from and why one is refused",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: [flag("kind", "string", `Only rows of this kind (${KINDS.join(", ")})`, { value: "<kind>" }), flag("id", "string", "Only this row (needs --kind)", { value: "<id>" })],
  examples: ["agha models catalogue show", "agha models catalogue show --kind provider --id openrouter"],
  async run(ctx) {
    const kind = ctx.flags.string("kind");
    const id = ctx.flags.string("id");
    if (kind !== undefined && !(KINDS as readonly string[]).includes(kind)) {
      throw new UsageError(`--kind is one of ${KINDS.join(", ")}`);
    }
    if (id !== undefined && kind === undefined) {
      throw new UsageError("--id needs --kind");
    }
    const catalogue = await ctx.client.modelCatalogue.read({ ...(kind === undefined ? {} : { kind: kind as Kind }), ...(id === undefined ? {} : { id }) });
    const rows = [...catalogue.labs, ...catalogue.models, ...catalogue.providers, ...catalogue.links];
    ctx.print(catalogue, () => orNone(rowsTable(rows), rows.length, "catalogue rows"));
  },
};

const apply: Command = {
  path: ["models", "catalogue", "apply"],
  summary: "Edit the catalogue's user layer with a batch of ops (upsert, unset, hide, reset), all or none; a JSON array from --in or standard input",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: [IN_FLAG],
  examples: ["agha models catalogue apply --in ops.json", "cat ops.json | agha models catalogue apply --in -"],
  async run(ctx) {
    const body = await readJsonInput(ctx.io, ctx.flags.string("in") ?? "-");
    if (!Array.isArray(body) || body.length === 0) {
      throw new UsageError('the input must be a non-empty JSON array of ops: [{"kind": "model", "op": "upsert", "id": "lab/card", "patch": {}}]');
    }
    const result = await ctx.client.modelCatalogue.apply({ ops: body as never });
    ctx.print(result, () => `applied ${body.length} op${body.length === 1 ? "" : "s"}\n${orNone(rowsTable(result.rows), result.rows.length, "rows touched")}`);
  },
};

const test: Command = {
  path: ["models", "catalogue", "test"],
  summary: "Test a provider's or a link's connection (reachable, credentials, model listed): no model is called, no tokens spent",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: [flag("provider", "string", "The provider id", { value: "<id>" }), flag("link", "string", "The link id (<provider>:<wire id>)", { value: "<id>" })],
  examples: ["agha models catalogue test --provider openrouter"],
  async run(ctx) {
    const provider = ctx.flags.string("provider");
    const link = ctx.flags.string("link");
    if ((provider === undefined) === (link === undefined)) {
      throw new UsageError("pass --provider <id> or --link <id>");
    }
    const result = await ctx.client.modelCatalogue.test({ ...(provider === undefined ? {} : { provider }), ...(link === undefined ? {} : { link }) });
    ctx.print(result, () =>
      [
        renderPairs([
          ["ok", result.ok],
          ["latency", `${result.latencyMs} ms`],
        ]),
        "",
        renderTable(["check", "ok", "detail"], result.checks.map((c) => [c.name, c.ok ? "yes" : "no", c.detail])),
      ].join("\n"),
    );
    return result.ok ? 0 : 1;
  },
};

export const MODEL_COMMANDS: readonly Command[] = [show, apply, test];
