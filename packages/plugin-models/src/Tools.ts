import { definePlugin } from "@agent-harness/kernel";

import { applyOps, CatalogueError, flatRows, readRows } from "./CatalogueEdit";
import type { CatalogueKind, CatalogueOp } from "./CatalogueEdit";
import { testConnection } from "./ConnectionTest";
import type { ConnectionDeps } from "./ConnectionTest";

/**
 * Plugin `models-tools`: the agent's three tools for the model catalogue, the same logic as the app's `model_catalogue.*` methods (`CatalogueEdit.ts`,
 * `ConnectionTest.ts`).
 *
 * `model_catalogue` reads (no approval): the labs, models, providers and links with the merged fields, origin, hidden, enabled, refused and, for a link, where each
 * field comes from; disabled and broken rows included. `model_edit` writes (asks a person every call, who sees the exact ops): the same ops as
 * `model_catalogue.apply`, all or none, a key-looking value refused. `model_test` asks every call too (it touches the network) and spends no tokens: it never calls a model.
 */

export const MODEL_CATALOGUE_TOOL = "model_catalogue";
export const MODEL_EDIT_TOOL = "model_edit";
export const MODEL_TEST_TOOL = "model_test";

const KINDS: readonly CatalogueKind[] = ["lab", "model", "provider", "link"];
const OPS = ["upsert", "unset", "hide", "reset"] as const;

export type ModelToolsOptions = {
  /** The network and the credential chain of `model_test`; tests give fakes. */
  readonly connection?: ConnectionDeps;
};

const str = (input: Readonly<Record<string, unknown>>, key: string): string | undefined => (typeof input[key] === "string" && input[key] !== "" ? (input[key] as string) : undefined);

function opsOf(input: Readonly<Record<string, unknown>>): CatalogueOp[] {
  const raw = input["ops"];
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error("give `ops`: a list of { kind, op, id, patch }");
  }
  return raw.map((entry, index): CatalogueOp => {
    const item = entry as Record<string, unknown>;
    const kind = item["kind"] as CatalogueKind;
    const op = item["op"] as (typeof OPS)[number];
    if (!KINDS.includes(kind) || !OPS.includes(op) || typeof item["id"] !== "string" || item["id"] === "") {
      throw new Error(`ops[${index}] must have a kind (${KINDS.join(", ")}), an op (${OPS.join(", ")}) and an id`);
    }
    const patch = item["patch"];
    if (patch !== undefined && (patch === null || typeof patch !== "object" || Array.isArray(patch))) {
      throw new Error(`ops[${index}].patch must be a map`);
    }
    return { kind, op, id: item["id"], ...(patch === undefined ? {} : { patch: patch as Record<string, unknown> }) };
  });
}

function refusal(error: unknown): never {
  throw error instanceof CatalogueError ? new Error(`${error.code}: ${error.message}`) : error;
}

export default definePlugin<ModelToolsOptions>({
  name: "models-tools",
  inject: ["tools", "modelsFiles"],
  apply(ctx, options) {
    ctx.tools.register(
      MODEL_CATALOGUE_TOOL,
      {
        description:
          "Read the model catalogue: its labs, models (cards), providers and links (a provider serving a model) with the merged fields, where each row comes from (shipped, user, patched), " +
          "whether it is hidden or enabled, why it is refused, and for a link which layer each field comes from. Disabled and broken rows are listed. With `kind` and `id` it returns one row.",
        access: "read",
        inputSchema: {
          type: "object",
          properties: {
            kind: { type: "string", enum: [...KINDS], description: "Only the rows of this kind." },
            id: { type: "string", description: "Only this row (with `kind`): a lab id, `<lab>/<card id>`, a provider id, or `<provider id>:<wire id>`." },
          },
        },
        handler: (input) => {
          try {
            const kind = str(input, "kind") as CatalogueKind | undefined;
            if (kind !== undefined && !KINDS.includes(kind)) {
              throw new Error(`kind must be one of ${KINDS.join(", ")}`);
            }
            return JSON.stringify(readRows(ctx.modelsFiles, { kind, id: str(input, "id") }), null, 2);
          } catch (error) {
            return refusal(error);
          }
        },
      },
      ctx,
    );
    ctx.tools.register(
      MODEL_EDIT_TOOL,
      {
        description:
          "Edit the model catalogue's user layer. `ops` is a list of { kind: lab|model|provider|link, op: upsert|unset|hide|reset, id, patch }: `upsert` merges `patch` into the row " +
          "(a field set to null clears the shipped value), `unset` clears the keys of `patch`, `hide` hides a shipped row (deletes one you added), `reset` drops your change of the row. " +
          "All or none: a row the parser refuses writes nothing and the reason is the error. A key (an API key, a token) is refused: use `credential_ref: secret:env:NAME`. " +
          "Read the rows first with `model_catalogue`. A person approves every call and sees the ops.",
        access: "write",
        inputSchema: {
          type: "object",
          properties: {
            ops: {
              type: "array",
              description: "The edits, applied together.",
              items: {
                type: "object",
                properties: {
                  kind: { type: "string", enum: [...KINDS] },
                  op: { type: "string", enum: [...OPS] },
                  id: { type: "string", description: "A lab id, `<lab>/<card id>`, a provider id, or `<provider id>:<wire id>`." },
                  patch: { type: "object", description: "The fields to set (upsert) or clear (unset), snake_case as in the model files." },
                },
                required: ["kind", "op", "id"],
              },
            },
          },
          required: ["ops"],
        },
        handler: (input) => {
          try {
            return JSON.stringify(flatRows(applyOps(ctx.modelsFiles, opsOf(input))), null, 2);
          } catch (error) {
            return refusal(error);
          }
        },
      },
      ctx,
    );
    ctx.tools.register(
      MODEL_TEST_TOOL,
      {
        description:
          "Test a provider's or a link's connection: is the endpoint reachable, do the credentials resolve, is the model installed (Ollama). It never calls a model and spends no tokens. " +
          "Give `provider` (an id) or `link` (`<provider id>:<wire id>`). A person approves every call, because it touches the network.",
        access: "write",
        inputSchema: {
          type: "object",
          properties: {
            provider: { type: "string", description: "A provider id." },
            link: { type: "string", description: "A link: `<provider id>:<wire id>`." },
          },
        },
        handler: async (input) => {
          try {
            return JSON.stringify(await testConnection(ctx.modelsFiles, { provider: str(input, "provider"), link: str(input, "link") }, options?.connection), null, 2);
          } catch (error) {
            return refusal(error);
          }
        },
      },
      ctx,
    );
  },
});
