import { fail } from "@agent-harness/client-sdk/testing";
import type { Script } from "@agent-harness/client-sdk/testing";

import { jsonCopy } from "../../../../packages/core/src/JsonCopy";
import { ModelCatalogueErrorCode } from "../../../../packages/core/src/ModelCatalogueErrors";
import { credentialProblem, getAt, setAt } from "../features/models/Fields";
import type { Dict } from "../features/models/Fields";
import { LINK_FIELDS } from "../features/models/Inherit";

// The model catalogue in the demo world: a shipped layer that never changes, a user layer that `model_catalogue.apply` edits, and the merge of the two, answered in
// the shape of `model_catalogue.read`. It lives in memory. A connection test answers from the rows alone: no model is ever called.

type Kind = "lab" | "model" | "provider" | "link";
type Layer = Record<Kind, Map<string, Dict>>;
type Op = { kind: Kind; op: "upsert" | "unset" | "hide" | "reset"; id: string; patch?: Dict };

const LISTS: Readonly<Record<Kind, "labs" | "models" | "providers" | "links">> = { lab: "labs", model: "models", provider: "providers", link: "links" };
const KINDS = Object.keys(LISTS) as Kind[];

const card = (id: string, name: string, window: number, input: string[], extra: Dict = {}): Dict => ({
  id,
  name,
  context_length: window,
  architecture: { input_modalities: input, output_modalities: ["text"] },
  top_provider: { max_completion_tokens: 8192 },
  supported_parameters: ["temperature", "tools"],
  ...extra,
});

const shipped = (): Layer => ({
  lab: new Map([["acme", { id: "acme", name: "Acme" }], ["northwind", { id: "northwind", name: "Northwind" }]]),
  model: new Map<string, Dict>([
    ["acme/swift", card("acme/swift", "Acme Swift", 200_000, ["text", "image"], { reasoning: { supported_efforts: ["low", "high"] }, extensions: { caching: { cache_points: true } } })],
    ["acme/deep", card("acme/deep", "Acme Deep", 1_000_000, ["text"], { pricing: { prompt: "0.000003", completion: "0.000015" } })],
    ["northwind/open", card("northwind/open", "Northwind Open", 32_768, ["text"])],
  ]),
  provider: new Map<string, Dict>([
    ["demo-cloud", { id: "demo-cloud", protocol: "bedrock", connection: { region: "eu-west-1" }, credential_ref: "secret:env:DEMO_CLOUD", model_defaults: { max_completion_tokens: 4096 }, enabled: true }],
    ["local", { id: "local", protocol: "ollama", connection: { base_url: "http://localhost:11434" }, enabled: true }],
  ]),
  link: new Map<string, Dict>([
    ["demo-cloud:acme.swift-v1", { id: "demo-cloud:acme.swift-v1", provider: "demo-cloud", model: "acme/swift", key: "swift", enabled: true, pricing: { prompt: "0.0000008" } }],
    ["demo-cloud:acme.deep-v2", { id: "demo-cloud:acme.deep-v2", provider: "demo-cloud", model: "acme/deep", enabled: true }],
    ["local:northwind-open", { id: "local:northwind-open", provider: "local", model: "northwind/open", enabled: true, context_length: 16_384 }],
  ]),
});

const clone = <T>(value: T): T => jsonCopy(value);
const isMap = (value: unknown): value is Dict => typeof value === "object" && value !== null && !Array.isArray(value);

/** `patch` laid over `base`: a key present replaces (an object merges key by key), a `null` removes. */
function merge(base: Dict, patch: Dict): Dict {
  const out = clone(base);
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) {
      delete out[key];
    } else if (isMap(value) && isMap(out[key])) {
      out[key] = merge(out[key] as Dict, value);
    } else {
      out[key] = isMap(value) ? merge({}, value) : value;
    }
  }
  return out;
}

/** The paths (as arrays) of the leaves of a patch, to say which fields a layer set. */
const leaves = (patch: Dict, prefix: readonly string[] = []): string[][] =>
  Object.entries(patch).flatMap(([key, value]) => (isMap(value) ? leaves(value, [...prefix, key]) : [[...prefix, key]]));

export type DemoModelCatalogue = { readonly script: Script; readonly userRows: () => Record<string, string[]> };

export function createModelCatalogue(): DemoModelCatalogue {
  const base = shipped();
  let user: Layer = { lab: new Map(), model: new Map(), provider: new Map(), link: new Map() };
  let hidden = new Set<string>();
  const hideKey = (kind: Kind, id: string): string => `${kind}:${id}`;

  const fieldsOf = (layer: Layer, kind: Kind, id: string): Dict | null => {
    const shippedRow = base[kind].get(id);
    const own = layer[kind].get(id);
    return shippedRow === undefined && own === undefined ? null : merge(shippedRow ?? {}, own ?? {});
  };

  const inheritedOf = (layer: Layer, fields: Dict): Dict => {
    const model = typeof fields["model"] === "string" ? fieldsOf(layer, "model", fields["model"]) : null;
    const provider = fieldsOf(layer, "provider", String(fields["provider"] ?? ""));
    const own = layer.link.get(String(fields["id"])) ?? {};
    const out: Dict = {};
    for (const field of LINK_FIELDS) {
      if (getAt(fields, field.path) !== undefined) {
        out[field.id] = getAt(own, field.path) !== undefined ? "user" : "link";
      } else if (field.providerDefault && getAt(provider, ["model_defaults", ...field.path]) !== undefined) {
        out[field.id] = "provider_default";
      } else if (field.card !== undefined && getAt(model, field.card) !== undefined) {
        out[field.id] = "model";
      }
    }
    return out;
  };

  const rowOf = (layer: Layer, hide: Set<string>, kind: Kind, id: string): Dict => {
    const fields = fieldsOf(layer, kind, id)!;
    const shippedRow = base[kind].has(id);
    const touched = layer[kind].has(id);
    const model = typeof fields["model"] === "string" && kind === "link" ? fieldsOf(layer, "model", fields["model"]) : undefined;
    return {
      kind,
      id,
      fields,
      origin: shippedRow ? (touched ? "patched" : "shipped") : "user",
      hidden: hide.has(hideKey(kind, id)),
      enabled: fields["enabled"] !== false,
      refused: kind === "link" && typeof fields["model"] === "string" && model === null ? `The model ${String(fields["model"])} is not in the catalogue.` : null,
      ...(kind === "link" ? { inherited: inheritedOf(layer, fields) } : {}),
    };
  };

  const idsOf = (layer: Layer, kind: Kind): string[] => [...new Set([...base[kind].keys(), ...layer[kind].keys()])];
  const rows = (kind: Kind, only?: string): Dict[] => idsOf(user, kind).filter((id) => only === undefined || id === only).map((id) => rowOf(user, hidden, kind, id));

  /** What is wrong with the catalogue after an edit; each message names the row. */
  const problems = (layer: Layer): string[] => {
    const out: string[] = [];
    for (const [id, own] of layer.provider) {
      const ref = getAt(own, ["credential_ref"]);
      const said = typeof ref === "string" ? credentialProblem(ref) : null;
      if (said !== null) {
        out.push(`provider ${id}: credential_ref: ${said}`);
      }
    }
    for (const id of idsOf(layer, "model")) {
      const fields = fieldsOf(layer, "model", id)!;
      if (typeof fields["name"] !== "string" || getAt(fields, ["architecture", "input_modalities"]) === undefined) {
        out.push(`model ${id}: a model needs a name and its modalities`);
      }
    }
    for (const id of idsOf(layer, "link")) {
      const fields = fieldsOf(layer, "link", id)!;
      if (typeof fields["model"] === "string" && fieldsOf(layer, "model", fields["model"]) === null) {
        out.push(`link ${id}: the model ${fields["model"]} is not in the catalogue`);
      }
      if (fieldsOf(layer, "provider", String(fields["provider"] ?? providerOf(id))) === null) {
        out.push(`link ${id}: the provider ${String(fields["provider"] ?? providerOf(id))} is not in the catalogue`);
      }
    }
    return out;
  };
  const providerOf = (address: string): string => address.split(":", 1)[0] ?? "";

  const applyOps = (ops: readonly Op[]): Dict[] => {
    const next: Layer = { lab: new Map(user.lab), model: new Map(user.model), provider: new Map(user.provider), link: new Map(user.link) };
    const nextHidden = new Set(hidden);
    for (const op of ops) {
      if (!KINDS.includes(op.kind)) {
        throw fail(ModelCatalogueErrorCode.Invalid, `Unknown kind ${String(op.kind)}.`);
      }
      const own = next[op.kind].get(op.id) ?? {};
      if (op.op === "upsert") {
        next[op.kind].set(op.id, merge(own, op.patch ?? {}));
        nextHidden.delete(hideKey(op.kind, op.id));
      } else if (op.op === "unset") {
        const cleared = clone(own);
        for (const path of leaves(op.patch ?? {})) {
          setAt(cleared, path, null);
        }
        next[op.kind].set(op.id, cleared);
      } else if (op.op === "hide") {
        nextHidden.add(hideKey(op.kind, op.id));
      } else {
        next[op.kind].delete(op.id);
        nextHidden.delete(hideKey(op.kind, op.id));
      }
    }
    // a user row that no layer fills is not a row
    for (const kind of KINDS) {
      for (const id of [...next[kind].keys()]) {
        if (!base[kind].has(id) && fieldsOf(next, kind, id) === null) {
          next[kind].delete(id);
        }
      }
    }
    const wrong = problems(next);
    if (wrong.length > 0) {
      throw fail(ModelCatalogueErrorCode.Invalid, wrong.join("\n"));
    }
    user = next;
    hidden = nextHidden;
    return ops.map((op) => (base[op.kind].has(op.id) || user[op.kind].has(op.id) ? rowOf(user, hidden, op.kind, op.id) : { kind: op.kind, id: op.id, fields: {}, origin: "user", hidden: false, enabled: false, refused: null }));
  };

  return {
    userRows: () => Object.fromEntries(KINDS.map((kind) => [kind, [...user[kind].keys()]])),
    script: {
      "model_catalogue.read": (params) => {
        const { kind, id } = params as { kind?: Kind; id?: string };
        const only = (list: Kind): Dict[] => (kind === undefined || kind === list ? rows(list, kind === undefined ? undefined : id) : []);
        return { labs: only("lab"), models: only("model"), providers: only("provider"), links: only("link") };
      },
      "model_catalogue.apply": (params) => ({ rows: applyOps((params as { ops: Op[] }).ops) }),
      "model_catalogue.test": (params) => {
        const { provider, link } = params as { provider?: string; link?: string };
        const providerId = provider ?? providerOf(link ?? "");
        const row = fieldsOf(user, "provider", providerId);
        if (row === null || (provider === undefined && link === undefined) || (link !== undefined && fieldsOf(user, "link", link) === null)) {
          throw fail(ModelCatalogueErrorCode.Invalid, `There is nothing called ${provider ?? link ?? ""} in the catalogue.`);
        }
        const credential = row["credential_ref"];
        return {
          ok: true,
          latencyMs: 12,
          checks: [
            { name: "reachable", ok: true, detail: "answered in the demo" },
            { name: "credentials", ok: true, detail: typeof credential === "string" ? `${credential} is set` : "none needed" },
            ...(link === undefined ? [] : [{ name: "model listed", ok: true, detail: link }]),
          ],
        };
      },
    },
  };
}
