import { UsageError } from "../Args";
import { flag } from "../Command";
import type { Command, Context } from "../Command";
import { EXIT } from "../Exit";
import { orNone, renderPairs, renderTable } from "../Format";
import { VERSION } from "../Version";

const perMillion = (price: string | undefined): string => (price === undefined ? "-" : `$${(Number(price) * 1_000_000).toFixed(2)}`);

/** The values of `--decision`: the decision eligibility the host reports on a model, or `any` for no filter. */
const DECISION_FILTERS = ["native", "structured", "plain", "any"] as const;

const models: Command = {
  path: ["models"],
  summary: "The models on offer with their prices per million tokens (or one model by its address)",
  usage: "[address]",
  min: 0,
  max: 1,
  client: true,
  flags: [flag("provider", "string", "Only this provider", { value: "<id>" }), flag("decision", "string", "Only models with this decision eligibility", { value: `<${DECISION_FILTERS.join("|")}>` })],
  examples: ["agha models", "agha models --provider anthropic", "agha models --decision plain", "agha models anthropic:claude-sonnet"],
  async run(ctx) {
    const address = ctx.args[0];
    if (address !== undefined) {
      const model = await ctx.client.models.get({ address });
      ctx.print(model, () =>
        renderPairs([
          ["address", model.address],
          ["name", model.name],
          ["lab", model.lab?.name],
          ["enabled", model.enabled],
          ["deprecated", model.deprecated],
          ["prompt / M", perMillion(model.pricing?.prompt)],
          ["completion / M", perMillion(model.pricing?.completion)],
        ]),
      );
      return;
    }
    const provider = ctx.flags.string("provider");
    const decision = ctx.flags.string("decision") ?? "any";
    if (!(DECISION_FILTERS as readonly string[]).includes(decision)) {
      throw new UsageError(`--decision is one of ${DECISION_FILTERS.join(", ")}`);
    }
    const listed = await ctx.client.models.list(provider === undefined ? {} : { providerId: provider });
    const page = decision === "any" ? listed : { ...listed, items: listed.items.filter((m) => m.decision === decision) };
    ctx.print(page, () =>
      orNone(renderTable(["address", "name", "in $/M", "out $/M", "state", "decision"], page.items.map((m) => [m.address, m.name, perMillion(m.pricing?.prompt), perMillion(m.pricing?.completion), m.deprecated ? "deprecated" : m.enabled ? "enabled" : "disabled", m.decision ?? "-"])), page.items.length, "models"),
    );
  },
};

const doctor: Command = {
  path: ["doctor"],
  summary: "Check the host: seams, embedding, storage, files, models, prompts; exits 1 when something required is missing",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: [],
  examples: ["agha doctor", "agha doctor --json"],
  async run(ctx) {
    const report = await ctx.client.config.doctor({});
    ctx.print(report, () => {
      const lines = [
        renderPairs([
          ["storage", `${report.storage.kind}${report.storage.concurrentUnits ? " (concurrent)" : ""}`],
          ["embedding", report.embedding.mode === "none" ? "none" : `${report.embedding.model} (${report.embedding.dimensions} dims)`],
          ["files", report.files.kind],
          ["models", `${report.models.count} (${report.models.unpriced} unpriced)`],
        ]),
        "",
        renderTable(["seam", "provider", "required"], report.seams.map((s) => [s.key, s.provider, s.required ? "yes" : "no"])),
      ];
      if (report.missing.length > 0) {
        lines.push("", `missing: ${report.missing.join(", ")}`);
      }
      lines.push("", report.warnings.length === 0 ? "no warnings" : report.warnings.map((w) => `warning: ${w}`).join("\n"));
      return lines.join("\n");
    });
    return report.missing.length > 0 ? EXIT.failure : EXIT.ok;
  },
};

const explain: Command = {
  path: ["explain"],
  summary: "Where a setting's value comes from: code, the config file, the session type, or the call",
  usage: "<key>",
  min: 1,
  max: 1,
  client: true,
  flags: [
    flag("type", "string", "Session type whose settings are the type layer (default chat)", { value: "<type>" }),
    flag("session", "string", "A session whose own settings are the session layer", { value: "<id>" }),
    flag("call", "string", "What one call asks for, as a JSON object (the call layer)", { value: "<json>" }),
  ],
  examples: ["agha explain agent.model", "agha explain embedding", "agha explain agent.model --session ses_123", `agha explain agent.model --call '{"agent":{"model":"p:m"}}'`],
  async run(ctx) {
    const type = ctx.flags.string("type");
    const session = ctx.flags.string("session");
    const callText = ctx.flags.string("call");
    let call: Record<string, unknown> | undefined;
    if (callText !== undefined) {
      try {
        const parsed: unknown = JSON.parse(callText);
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          throw new Error("not an object");
        }
        call = parsed as Record<string, unknown>;
      } catch {
        throw new UsageError(`--call is a JSON object such as '{"agent":{"model":"p:m"}}'`);
      }
    }
    const result = await ctx.client.config.explain({
      key: ctx.args[0]!,
      ...(type === undefined ? {} : { sessionType: type }),
      ...(session === undefined ? {} : { sessionId: session }),
      ...(call === undefined ? {} : { call }),
    });
    ctx.print(result, () => {
      const head = renderPairs([
        ["key", result.key],
        ["value", result.value === undefined ? "(unset)" : JSON.stringify(result.value)],
        ["layer", result.layer],
        ["origin", result.origin],
      ]);
      const offered = result.offered.map((o) => `  ${o.applied ? "*" : " "} ${o.layer}: ${JSON.stringify(o.value)} (${o.origin})`);
      return offered.length === 0 ? head : `${head}\noffered:\n${offered.join("\n")}`;
    });
  },
};

const config: Command = {
  path: ["config"],
  summary: "How the host is set up: storage, embedding, tenant, files, loops (see `profile show` for this program's own settings)",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: [],
  examples: ["agha config"],
  async run(ctx) {
    const d = await ctx.client.config.describe({});
    ctx.print(d, () =>
      renderPairs([
        ["tenant", d.tenant],
        ["storage", d.storage],
        ["concurrent units", d.concurrentUnits],
        ["embedding", d.embedding],
        ["files", d.files],
        ["extractors", d.extractors],
        ["loops", d.loops.join(", ")],
        ...Object.entries(d.seams ?? {}).map(([seam, provider]) => [`seam ${seam}`, provider] as const),
      ]),
    );
  },
};

const configKeys: Command = {
  path: ["config", "keys"],
  summary: "The setting keys `explain` understands",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: [],
  examples: ["agha config keys"],
  async run(ctx) {
    const keys = await ctx.client.config.keys({});
    ctx.print(keys, () => [...keys.keys, ...keys.hostKeys].join("\n"));
  },
};

const whoami: Command = {
  path: ["whoami"],
  summary: "Who the token says you are, and which server (or in-process host) answered",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: [],
  examples: ["agha whoami"],
  async run(ctx) {
    const me = await ctx.client.meta.whoami({});
    const where = ctx.settings.mode === "local" ? "in process (--local)" : ctx.settings.url;
    ctx.print({ ...me, server: where }, () =>
      renderPairs([
        ["caller", me.caller.id],
        ["name", me.caller.name],
        ["kind", me.caller.kind],
        ["tenant", me.tenant],
        ["server", where],
      ]),
    );
  },
};

const health: Command = {
  path: ["health"],
  summary: "Is the server up: liveness only, no token needed",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: [],
  examples: ["agha health"],
  async run(ctx) {
    const result = await ctx.client.meta.health({});
    ctx.print(result, () => `${result.status}, server ${result.version} (build ${result.buildId})`);
  },
};

type ServerInfo = Awaited<ReturnType<Context["client"]["meta"]["info"]>>;

const infoPairs = (info: ServerInfo): [string, string | number | boolean][] => [
  ["server version", info.serverVersion],
  ["build id", info.buildId],
  ["protocol", `${info.protocol.min} to ${info.protocol.max}`],
  ["trace", info.features.trace],
  ["feed", info.features.feed],
  ["files", info.features.files],
  ["extractors", info.features.extractors],
  ["search modes", JSON.stringify(info.features.searchModes)],
  ["missing", info.doctor.missing.join(", ")],
  ["warnings", info.doctor.warnings.length],
];

const info: Command = {
  path: ["info"],
  summary: "The server's protocol range, version and features, with the doctor summary",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: [],
  examples: ["agha info", "agha info --json"],
  async run(ctx) {
    const result = await ctx.client.meta.info({});
    ctx.print(result, () => renderPairs(infoPairs(result)));
  },
};

const version: Command = {
  path: ["version"],
  summary: "This program's version; with --server also the server's",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: [flag("server", "boolean", "Also ask the server for its version and protocol range")],
  examples: ["agha version", "agha version --server"],
  async run(ctx) {
    if (!ctx.flags.bool("server")) {
      ctx.print({ cli: VERSION }, () => `agha ${VERSION}`);
      return;
    }
    const result = await ctx.client.meta.info({});
    ctx.print({ cli: VERSION, server: { version: result.serverVersion, protocol: result.protocol } }, () =>
      renderPairs([
        ["agha", VERSION],
        ["server", result.serverVersion],
        ["protocol", `${result.protocol.min} to ${result.protocol.max}`],
      ]),
    );
  },
};

const operationsCatalogue: Command = {
  path: ["operations", "catalogue"],
  summary: "The aspects and their operations: ids, prompt ids and the endpoint kinds each runs on",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: [],
  examples: ["agha operations catalogue"],
  async run(ctx) {
    const catalogue = await ctx.client.operations.catalogue();
    ctx.print(catalogue, () =>
      renderTable(
        ["aspect", "operation", "prompt", "endpoints", "implemented"],
        catalogue.aspects.flatMap((aspect) => aspect.operations.map((o) => [aspect.id, o.id, o.promptId, o.endpoints.join(","), o.implementedEndpoints.join(",")])),
      ),
    );
  },
};

export const INFO_COMMANDS: readonly Command[] = [models, operationsCatalogue, health, info, version, doctor, explain, config, configKeys, whoami];
