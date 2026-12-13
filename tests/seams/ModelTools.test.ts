import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { bootHarness } from "@agent-harness/kernel";
import type { IKernel } from "@agent-harness/kernel";
import { MODEL_CATALOGUE_TOOL, MODEL_EDIT_TOOL, MODEL_TEST_TOOL } from "@agent-harness/plugin-models";

// `models-tools`: the agent reads the catalogue (`model_catalogue`), edits its user layer (`model_edit`) and tests a connection (`model_test`), with the logic
// of the app's `model_catalogue.*` methods.

const ROOT = resolve(import.meta.dir, "..", "..");
const CARD = "anthropic/claude-haiku-5-5";
const kernels: IKernel[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(kernels.splice(0).map((kernel) => kernel.dispose()));
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

async function boot(): Promise<{ kernel: IKernel; user: string; urls: string[] }> {
  const dir = mkdtempSync(join(tmpdir(), "model-tools-"));
  dirs.push(dir);
  const user = join(dir, "models.user.yaml");
  const urls: string[] = [];
  const kernel = await bootHarness({
    plugins: [
      {
        id: "models",
        module: "@agent-harness/plugin-models/Catalogue",
        options: { labs: join(ROOT, "tests", "fixtures", "model-catalogue", "bedrock-model_labs.yaml"), providers: join(ROOT, "tests", "fixtures", "model-catalogue", "bedrock-model_providers.yaml"), user },
      },
      {
        id: "models-tools",
        module: "@agent-harness/plugin-models/Tools",
        options: {
          // the network and the AWS chain are fakes: no real profile, no real request
          connection: {
            fetch: async (url: string) => {
              urls.push(String(url));
              return new Response("", { status: 403 });
            },
            credentials: async () => undefined,
          },
        },
      },
    ] as never,
  });
  kernels.push(kernel);
  return { kernel, user, urls };
}
const call = async (kernel: IKernel, tool: string, input: Record<string, unknown>): Promise<string> => String(await kernel.root.tools.get(tool)!.handler(input, {} as never));
const refusal = (kernel: IKernel, tool: string, input: Record<string, unknown>): Promise<string> =>
  call(kernel, tool, input).then(
    () => "",
    (error: Error) => error.message,
  );

describe("model_catalogue, model_edit and model_test", () => {
  test.each([
    [MODEL_CATALOGUE_TOOL, "read"],
    [MODEL_EDIT_TOOL, "write"],
    [MODEL_TEST_TOOL, "write"],
  ] as const)("%s is a %s tool, and never unasked", async (tool, access) => {
    const entry = (await boot()).kernel.root.tools.get(tool)!;
    expect(entry.access).toBe(access);
    expect(entry.unasked).toBeUndefined();
  });

  test("the edit's schema shows the ops, and the read narrows by kind and id", async () => {
    const { kernel } = await boot();
    expect(JSON.stringify(kernel.root.tools.get(MODEL_EDIT_TOOL)!.inputSchema)).toContain("upsert");
    const one = JSON.parse(await call(kernel, MODEL_CATALOGUE_TOOL, { kind: "model", id: CARD }));
    expect(one.models.map((row: { id: string }) => row.id)).toEqual([CARD]);
    expect(one.links).toEqual([]);
  });

  test("an edit is written, the next read shows it patched, and a reset removes it", async () => {
    const { kernel, user } = await boot();
    await call(kernel, MODEL_EDIT_TOOL, { ops: [{ kind: "model", op: "upsert", id: CARD, patch: { context_length: 12345 } }] });
    expect(readFileSync(user, "utf8")).toContain("12345");
    const row = JSON.parse(await call(kernel, MODEL_CATALOGUE_TOOL, { kind: "model", id: CARD })).models[0];
    expect(row).toMatchObject({ origin: "patched", fields: { context_length: 12345 } });
    await call(kernel, MODEL_EDIT_TOOL, { ops: [{ kind: "model", op: "reset", id: CARD }] });
    expect(JSON.parse(await call(kernel, MODEL_CATALOGUE_TOOL, { kind: "model", id: CARD })).models[0].origin).toBe("shipped");
  });

  test.each([
    ["a key-looking value", { kind: "provider", op: "upsert", id: "bedrock-eu", patch: { credential_ref: "AKIAABCDEFGHIJKLMNOP" } }, "looks like a key"],
    ["a row the parser refuses", { kind: "model", op: "upsert", id: CARD, patch: { context_length: -1 } }, "model_invalid"],
  ])("%s is refused and writes nothing", async (_what, op, why) => {
    const { kernel, user } = await boot();
    const error = await refusal(kernel, MODEL_EDIT_TOOL, { ops: [op] });
    expect(error).toContain(why);
    expect(error).not.toContain("AKIAABCDEFGHIJKLMNOP");
    expect(existsSync(user)).toBe(false);
  });

  test("model_test asks the network through the injected fetch only, and needs a provider or a link", async () => {
    const { kernel, urls } = await boot();
    const result = JSON.parse(await call(kernel, MODEL_TEST_TOOL, { provider: "bedrock-eu" }));
    expect(result.ok).toBe(true);
    expect(urls).toEqual(["https://bedrock-runtime.eu-west-1.amazonaws.com/"]);
    expect(await refusal(kernel, MODEL_TEST_TOOL, {})).toContain("model_invalid");
  });
});
