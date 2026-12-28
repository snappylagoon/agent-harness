import { INHERIT_MODEL, operationSettings } from "@agent-harness/agent";
import type { OperationsSettings } from "@agent-harness/agent";
import { ENDPOINT_KINDS, OPERATIONS, OPERATION_IDS } from "@agent-harness/core";
import { SEAM_KEYS } from "@agent-harness/kernel";
import type { IKernel } from "@agent-harness/kernel";
import type { HostPrompts } from "./HostPrompts";
import type { MemoryEmbedding } from "@agent-harness/sessions/services";
import type { AuthFacts } from "@agent-harness/plugin-auth";
import { FILES_DEFAULTS } from "./Explain";

export const REQUIRED_SEAMS: readonly string[] = ["storage"];

export const EXPERIMENTAL_PLUGINS: readonly { readonly entry: RegExp; readonly what: string }[] = [
  { entry: /(?:plugin-harnesses\/(?:src\/)?|(?:^|[\\/])plugins[\\/]harnesses[\\/]src[\\/])Pi(?:\.ts)?$/, what: "the pi CLI harness" },
  { entry: /(?:plugin-harnesses\/(?:src\/)?|(?:^|[\\/])plugins[\\/]harnesses[\\/]src[\\/])Codex(?:\.ts)?$/, what: "the codex CLI harness (it runs through the model gateway, also experimental)" },
  { entry: /(?:plugin-harnesses\/(?:src\/)?|(?:^|[\\/])plugins[\\/]harnesses[\\/]src[\\/])Antigravity(?:\.ts)?$/, what: "the antigravity ACP harness" },
  { entry: /(?:plugin-harnesses\/(?:src\/)?|(?:^|[\\/])plugins[\\/]harnesses[\\/]src[\\/])Grok(?:\.ts)?$/, what: "the grok ACP harness" },
];

export interface IDoctorSeam {
  readonly key: string;
  readonly provider: string;
  readonly required: boolean;
}

export interface IDoctorPrompt {
  readonly id: string;
  readonly source: "config" | "builtin";
  readonly origin: string;
  readonly settingIn: readonly string[];
}

export interface IDoctorSecrets {
  readonly mounted: boolean;
  readonly provider: string;
  readonly schemes: readonly string[];
  readonly references: readonly { readonly row: string; readonly field: string; readonly reference: string; readonly resolves: boolean }[];
  readonly plaintext: readonly { readonly row: string; readonly field: string }[];
  readonly allowPlaintext: boolean;
}

export interface IHostReport {
  readonly seams: readonly IDoctorSeam[];
  readonly missing: readonly string[];
  readonly embedding: { readonly mode: "none" | "model"; readonly model: string | null; readonly dimensions: number | null; readonly judge: string | null };
  readonly storage: { readonly kind: string | null; readonly concurrentUnits: boolean | null };
  readonly files: { readonly kind: string; readonly limits: typeof FILES_DEFAULTS;  readonly ingest: { readonly extractors: string; readonly byState: Readonly<Record<string, number>> | null; readonly failures: Readonly<Record<string, number>> };  readonly collectorEverySeconds: number | null };
  readonly secrets: IDoctorSecrets;
  readonly auth: {
    readonly authenticators: readonly string[];
    readonly pepper: AuthFacts["pepper"] | "none";
    readonly tokens: Readonly<Record<string, { readonly active: number; readonly expired: number; readonly revoked: number }>> | null;
  };
  readonly models: { readonly count: number; readonly unpriced: readonly string[] };
  readonly prompts: readonly IDoctorPrompt[];
  readonly warnings: readonly string[];
}

export interface IDoctorInput {
  readonly kernel: IKernel;
  readonly secrets: IDoctorSecrets;
  readonly embedding: MemoryEmbedding | null;
  readonly storage: { readonly kind: string; readonly concurrentUnits: boolean } | null;
  readonly types: ReadonlyMap<string, { readonly version: number; readonly config: object }>;
  readonly agentModel: string | null;
  readonly hasAgentSource: boolean;
  readonly embeddingLoopOff: boolean;
  readonly files: { readonly kind: string; readonly missingEnv: readonly string[] } | null;
  readonly auth: { readonly facts: AuthFacts; readonly tokens: IHostReport["auth"]["tokens"] } | null;
  readonly filesCollectorEverySeconds: number | null;
  readonly ingest: { readonly extractors: string; readonly counts: { readonly byState: Readonly<Record<string, number>>; readonly byError: Readonly<Record<string, number>> } | null };
}

function at(source: unknown, path: readonly string[]): unknown {
  let current = source;
  for (const part of path) {
    if (current === null || typeof current !== "object") {
      return undefined;
    }
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function promptPaths(id: string): string[][] {
  const paths: string[][] = [];
  for (const operation of OPERATION_IDS.map((key) => OPERATIONS[key]).filter((entry) => entry.promptId === id)) {
    for (const root of [["operations"], ["agent", "operations"]]) {
      paths.push([...root, operation.aspect, "prompt"], [...root, operation.aspect, "operations", operation.operation, "prompt"]);
    }
  }
  return paths;
}

function judgeModels(types: IDoctorInput["types"]): string[] {
  const found = new Set<string>();
  for (const layer of types.values()) {
    const operations = (layer.config as { readonly operations?: OperationsSettings }).operations;
    const executor = operationSettings(operations, OPERATIONS["memory.resolve"].id).executors.find((one) => one.endpoint === ENDPOINT_KINDS.Chat);
    const model = executor !== undefined && "model" in executor && executor.model !== INHERIT_MODEL ? executor.model : operations?.model;
    if (model !== undefined && model !== "") {
      found.add(model);
    }
  }
  return [...found];
}

export function buildReport(input: IDoctorInput, promptsContract: HostPrompts): IHostReport {
  const snapshot = input.kernel.snapshot();
  const root = input.kernel.root;
  const warnings: string[] = [];

  const seams: IDoctorSeam[] = SEAM_KEYS.map((key) => {
    const required = REQUIRED_SEAMS.includes(key);
    const provided = snapshot.services[key];
    const provider = provided === undefined ? (required ? "missing" : "default") : provided.startsWith("host-") ? "host option" : provided;
    return { key, provider, required };
  });
  const missing = seams.filter((seam) => seam.provider === "missing").map((seam) => seam.key);
  for (const key of missing) {
    warnings.push(`the \`${key}\` seam has no provider: add a \`${key}\` row to the plugins`);
  }

  for (const row of snapshot.plugins) {
    const experimental = row.enabled && row.status !== "failed" ? EXPERIMENTAL_PLUGINS.find((item) => item.entry.test(row.module)) : undefined;
    if (experimental !== undefined) {
      warnings.push(`plugin \`${row.id}\` is experimental: ${experimental.what}; no stability promise, it may change or be removed (docs/EXPERIMENTAL.md)`);
    }
  }

  const judges = judgeModels(input.types);
  const judge = judges.length === 0 ? null : judges.join(", ");
  if (input.embedding !== null) {
    if (judge === null) {
      warnings.push(
        `the embedding is ${input.embedding.model} and no session type gives the memory.resolve judge a model: a fact between the resolve thresholds stays a cluster of its own (set operations.memory.operations.resolve.executors)`,
      );
    }
    if (input.embeddingLoopOff) {
      warnings.push("the embedding is set and loops.embedding is off: nothing embeds what the journal queues unless the program calls host.drain()");
    }
  }
  if (input.files !== null && input.files.missingEnv.length > 0) {
    warnings.push(`the ${input.files.kind} file store takes its credentials from environment variables that are empty: ${input.files.missingEnv.join(", ")}`);
  }
  if (input.files !== null && input.filesCollectorEverySeconds === null) {
    warnings.push("a file store is mounted and loops.files is off: blobs of deleted files stay until the program calls collectFileBlobs");
  }
  if (input.ingest.extractors !== "none" && input.embeddingLoopOff) {
    warnings.push("extractors are mounted and loops.embedding is off: attached documents are not extracted unless the program calls host.drain()");
  }
  const failed = input.ingest.counts?.byState["failed"] ?? 0;
  if (failed > 0) {
    warnings.push(`${failed} attached file(s) could not be extracted (${Object.entries(input.ingest.counts?.byError ?? {}).map(([code, n]) => `${code}: ${n}`).join(", ")})`);
  }
  for (const item of input.secrets.plaintext) {
    warnings.push(`plugin \`${item.row}\` field \`${item.field}\` holds a plain value where a secret belongs: write a reference such as secret:env:NAME`);
  }
  for (const item of input.secrets.references.filter((found) => !found.resolves)) {
    warnings.push(`plugin \`${item.row}\` field \`${item.field}\`: the reference ${item.reference} does not resolve`);
  }
  if (!input.secrets.mounted && input.secrets.references.length > 0) {
    warnings.push(`${input.secrets.references.length} secret reference(s) in the plugins and no \`secrets\` seam mounted: only secret:env: references resolve (add a \`secrets\` row)`);
  }
  if (input.secrets.allowPlaintext) {
    warnings.push("plaintext secrets are allowed (allowPlaintextSecrets): a secret-typed field may hold a plain value; for development only");
  }
  if (input.auth !== null) {
    const { facts } = input.auth;
    if (facts.pepper === "missing") {
      warnings.push(`the auth seam has no token pepper, so the database and static authenticators refuse every token: ${facts.pepperError ?? "set the pepper"}`);
    }
    if (facts.staticExpired.length > 0) {
      warnings.push(`static token rows are past their expires_at: ${facts.staticExpired.join(", ")}`);
    }
    if (facts.launchConfigured === false) {
      warnings.push("the launch authenticator's environment variable is empty: the launch token is refused");
    }
  }
  if (!input.hasAgentSource) {
    warnings.push("the host has no `agent` or `agents`: a turn is refused `no_agent_source`");
  }

  const entries = root.get("models")?.list() ?? [];
  const unpriced = entries
    .filter((row) => (root.get("models")?.get(row.id) as { pricing?: unknown } | undefined)?.pricing === undefined)
    .map((row) => row.id);
  for (const [role, address] of [["agent", input.agentModel], ["embedding", input.embedding?.model ?? null], ...judges.map((address) => ["judge", address] as const)] as const) {
    if (address !== null && unpriced.includes(address)) {
      warnings.push(`the ${role} model ${address} has no price: its usage is not costed`);
    }
  }

  const owners = new Map(snapshot.registries.prompts.map((row) => [row.id, row.owner] as const));
  const prompts: IDoctorPrompt[] = promptsContract.operations.ids.map((id) => {
    const paths = promptPaths(id);
    const settingIn = [...input.types].filter(([, layer]) => paths.some((path) => at(layer.config, path) !== undefined)).map(([code]) => code);
    const owner = owners.get(id);
    return owner === undefined
      ? { id, source: "builtin", origin: "built-in", settingIn }
      : { id, source: "config", origin: `prompts registry (plugin row ${owner})`, settingIn };
  });

  return {
    seams,
    missing,
    embedding: {
      mode: input.embedding === null ? "none" : "model",
      model: input.embedding?.model ?? null,
      dimensions: input.embedding?.dimensions ?? null,
      judge,
    },
    storage: { kind: input.storage?.kind ?? null, concurrentUnits: input.storage?.concurrentUnits ?? null },
    files: {
      kind: input.files?.kind ?? "none",
      limits: FILES_DEFAULTS,
      collectorEverySeconds: input.files === null ? null : input.filesCollectorEverySeconds,
      ingest: { extractors: input.ingest.extractors, byState: input.ingest.counts?.byState ?? null, failures: input.ingest.counts?.byError ?? {} },
    },
    secrets: input.secrets,
    auth: { authenticators: input.auth?.facts.authenticators ?? [], pepper: input.auth?.facts.pepper ?? "none", tokens: input.auth?.tokens ?? null },
    models: { count: entries.length, unpriced },
    prompts,
    warnings,
  };
}

export function renderReport(report: IHostReport): string {
  const lines: string[] = ["seams"];
  for (const seam of report.seams) {
    lines.push(`  ${seam.key.padEnd(11)} ${seam.provider}${seam.required ? " (required)" : ""}`);
  }
  const e = report.embedding;
  lines.push(
    "embedding",
    e.mode === "none" ? "  none: search by words, grep and glob" : `  ${e.model}, dimensions ${e.dimensions ?? "the model's own"}, judge ${e.judge ?? "none"}`,
    "storage",
    `  ${report.storage.kind ?? "none"}${report.storage.concurrentUnits === null ? "" : report.storage.concurrentUnits ? ", a unit of its own per job" : ", one shared unit"}`,
    "files",
    `  ${report.files.kind}, at most ${report.files.limits.maxBytes} bytes a file and ${report.files.limits.maxPerSession} a session, types ${report.files.limits.allowedTypes?.join(", ") ?? "all"}`,
    `  blob collector: ${report.files.collectorEverySeconds === null ? "off" : `every ${report.files.collectorEverySeconds} s`}`,
    `  extractors: ${report.files.ingest.extractors}; files by ingest state: ${report.files.ingest.byState === null ? "not read" : Object.entries(report.files.ingest.byState).filter(([, n]) => n > 0).map(([state, n]) => `${state} ${n}`).join(", ") || "none"}`,
    "secrets",
    `  ${report.secrets.mounted ? `${report.secrets.provider}, schemes ${report.secrets.schemes.join(", ") || "none"}` : "no seam mounted (secret:env: references only)"}`,
    ...report.secrets.references.map((item) => `  ${item.row}.${item.field} = ${item.reference}: ${item.resolves ? "resolves" : "does not resolve"}`),
    `auth: ${report.auth.authenticators.length === 0 ? "none" : `${report.auth.authenticators.join(", ")}; pepper ${report.auth.pepper}${report.auth.tokens === null ? "" : `; tokens ${Object.entries(report.auth.tokens).map(([tenant, n]) => `${tenant} ${n.active} active, ${n.expired} expired, ${n.revoked} revoked`).join("; ")}`}`}`,
    `models: ${report.models.count}, without a price: ${report.models.unpriced.length === 0 ? "none" : report.models.unpriced.join(", ")}`,
    "prompts",
  );
  for (const prompt of report.prompts) {
    lines.push(`  ${prompt.id.padEnd(22)} ${prompt.origin}${prompt.settingIn.length === 0 ? "" : `; set in ${prompt.settingIn.join(", ")}`}`);
  }
  lines.push(report.warnings.length === 0 ? "warnings: none" : "warnings", ...report.warnings.map((warning) => `  - ${warning}`));
  return lines.join("\n");
}
