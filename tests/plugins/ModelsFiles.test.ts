import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { bootHarness } from "@agent-harness/kernel";
import type { IKernel } from "@agent-harness/kernel";
import type { ModelsFiles } from "@agent-harness/plugin-models/ModelsFiles";

// The model files through the `modelsFiles` service: the user layer over the shipped files, a write that shows at once with no watcher,
// a followed hand edit, a refused edit that leaves the last good set serving, and the provider plugins that follow the files.

const ROOT = resolve(import.meta.dir, "..", "..");
const LABS = join(ROOT, "tests", "fixtures", "model-catalogue", "bedrock-model_labs.yaml");
const PROVIDERS = join(ROOT, "tests", "fixtures", "model-catalogue", "bedrock-model_providers.yaml");
const CARD = "anthropic/claude-haiku-5-5";
const LINK = "bedrock-eu:eu.anthropic.claude-haiku-5-5";

const kernels: IKernel[] = [];
const dirs: string[] = [];

type Opened = { readonly kernel: IKernel; readonly user: string; readonly refused: string[] };

async function open(userText?: string, options: Record<string, unknown> = {}): Promise<Opened> {
  const dir = mkdtempSync(join(tmpdir(), "models-files-"));
  dirs.push(dir);
  // the app data folder is there (the app makes it); the user file is not, until a write
  mkdirSync(join(dir, "app"));
  const user = join(dir, "app", "models.user.yaml");
  if (userText !== undefined) {
    // an existing user file: the plugin reads it, and never makes one
    writeFileSync(join(dir, "seed.yaml"), userText);
  }
  const kernel = await bootHarness({ plugins: [] });
  kernels.push(kernel);
  const refused: string[] = [];
  kernel.root.on("models/refused", (refusal) => void refused.push(refusal.message));
  const seeded = userText === undefined ? user : join(dir, "seed.yaml");
  await kernel.mount({
    id: "models",
    module: "@agent-harness/plugin-models/Catalogue",
    options: { labs: LABS, providers: PROVIDERS, user: seeded, ...options },
  });
  await kernel.mount({ id: "bedrock", module: "@agent-harness/plugin-providers/Bedrock" });
  await kernel.mount({ id: "ollama", module: "@agent-harness/plugin-providers/Ollama" });
  return { kernel, user: seeded, refused };
}

const files = (kernel: IKernel): ModelsFiles => kernel.root.modelsFiles;
const has = (kernel: IKernel, registry: "models" | "providers", id: string): boolean => kernel.root[registry].get(id) !== undefined;

async function until(condition: () => boolean, what: string, timeoutMs = 5000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > end) {
      throw new Error(`STALE: ${what}`);
    }
    await new Promise((done) => setTimeout(done, 50));
  }
}

afterEach(async () => {
  await Promise.all(kernels.splice(0).map((kernel) => kernel.dispose()));
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

describe("the user layer in the models registry", () => {
  const cases: ReadonlyArray<{ name: string; user: string; check: (kernel: IKernel) => void }> = [
    {
      name: "a link that hides a shipped offering takes it out",
      user: `links:\n  - { id: "${LINK}", hidden: true }\n`,
      check: (kernel) => expect(has(kernel, "models", LINK)).toBe(false),
    },
    {
      name: "a patch of a link is what the entry carries",
      user: `links:\n  - { id: "${LINK}", max_prompt_tokens: 123456 }\n`,
      check: (kernel) => expect((kernel.root.models.get(LINK) as { providerModel: { maxPromptTokens?: number } }).providerModel.maxPromptTokens).toBe(123456),
    },
  ];
  test.each(cases)("$name", async ({ user, check }) => {
    check((await open(user)).kernel);
  });

  test("no user file is created, and the shipped offering is served", async () => {
    const { kernel, user } = await open();
    expect(has(kernel, "models", LINK)).toBe(true);
    expect(existsSync(user)).toBe(false);
  });
});

describe("a write and a refresh", () => {
  test("show at once with no watcher; the write is whole", async () => {
    const { kernel, user } = await open();
    files(kernel).write(`links:\n  - { id: "${LINK}", hidden: true }\n`);
    expect(readFileSync(user, "utf8")).toContain("hidden: true");
    expect(has(kernel, "models", LINK)).toBe(true);
    files(kernel).refresh();
    expect(has(kernel, "models", LINK)).toBe(false);
    files(kernel).write("");
    files(kernel).refresh();
    expect(has(kernel, "models", LINK)).toBe(true);
  });

  test("reach the provider plugins: a hidden provider is gone and comes back", async () => {
    const { kernel } = await open();
    for (const provider of ["bedrock-us", "ollama"]) {
      expect(has(kernel, "providers", provider)).toBe(true);
      files(kernel).write(`providers:\n  - { id: ${provider}, hidden: true }\n`);
      files(kernel).refresh();
      expect(has(kernel, "providers", provider)).toBe(false);
      files(kernel).write("");
      files(kernel).refresh();
      expect(has(kernel, "providers", provider)).toBe(true);
    }
  });
});

describe("a hand edit", () => {
  test("is followed with watch: true", async () => {
    const { kernel } = await open(undefined, { watch: true });
    expect(has(kernel, "models", LINK)).toBe(true);
    // a file written straight to the path, as an editor does
    files(kernel).write("");
    writeFileSync(files(kernel).userPath!, `links:\n  - { id: "${LINK}", hidden: true }\n`);
    await until(() => !has(kernel, "models", LINK), "the hand edit was not followed");
  });

  test("that does not add up is announced as models/refused and the last good set keeps serving", async () => {
    const { kernel, refused } = await open(undefined, { watch: true });
    files(kernel).write(`models:\n  - { id: ${CARD}, nonsense_field: 1 }\n`);
    files(kernel).refresh();
    expect(refused.length).toBeGreaterThan(0);
    expect(refused[0]).toContain("models.user.yaml");
    expect(has(kernel, "models", LINK)).toBe(true);
    expect(has(kernel, "providers", "bedrock-eu")).toBe(true);
  });
});
