import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { textLimits } from "@agent-harness/core/models/Capabilities";
import { InMemoryCatalogue, isResolvedModel, resolveAddress } from "@agent-harness/core/models/Catalogue";
import type { AiResolvedModel } from "@agent-harness/core/models/Catalogue";
import {
  MODEL_USER_ENV,
  MODEL_USER_FILE,
  enabledProviderModels,
  modelFilePaths,
  parseModelFiles,
  readModelFiles,
} from "@agent-harness/core/models/File";
import type { ModelFiles } from "@agent-harness/core/models/File";

const ROOT = join(import.meta.dir, "..", "..");
const LABS = { text: readFileSync(join(ROOT, "tests", "fixtures", "model-catalogue", "bedrock-model_labs.yaml"), "utf8"), source: "model_labs.yaml" };
const PROVIDERS = { text: readFileSync(join(ROOT, "tests", "fixtures", "model-catalogue", "bedrock-model_providers.yaml"), "utf8"), source: "model_providers.yaml" };
const USER = "models.user.yaml";

const CARD = "anthropic/claude-haiku-5-5";
const LINK = "bedrock-eu:eu.anthropic.claude-haiku-5-5";

function merged(user: string): ModelFiles {
  return parseModelFiles(LABS, PROVIDERS, { text: user, source: USER });
}

async function resolved(files: ModelFiles, address: string): Promise<AiResolvedModel> {
  const catalogue = new InMemoryCatalogue({
    providers: files.providers,
    providerModels: enabledProviderModels(files),
    labs: files.labs,
    labModels: files.labModels,
  });
  const found = await resolveAddress(catalogue, address);
  if (!isResolvedModel(found)) {
    throw new Error(`${address} did not resolve`);
  }
  return found;
}

const window = (model: AiResolvedModel): number | undefined => textLimits(model.capabilities).maxContextLength;

describe("the user layer merged over the shipped files", () => {
  test("nested patches record only changed leaf paths, including a removed value", () => {
    const files = merged(`links:\n  - id: "${LINK}"\n    pricing: { prompt: "0.000001", completion: null }\n    overrides: { input: { cache_points: false } }\n`);
    expect([...(files.patched.links.get(LINK) ?? [])]).toEqual(["pricing.prompt", "pricing.completion", "overrides.input.cache_points"]);
  });

  test("no user file, an empty one and no layer at all are the shipped catalogue", () => {
    const shipped = parseModelFiles(LABS, PROVIDERS);
    for (const text of ["", "# nothing yet\n", "labs: []\nmodels: []\nproviders: []\nlinks: []\n"]) {
      const files = merged(text);
      expect(files.labModels).toEqual(shipped.labModels);
      expect(files.providerModels).toEqual(shipped.providerModels);
      expect(files.providers).toEqual(shipped.providers);
      expect(files.orphans).toEqual([]);
      expect(files.patched.models.size + files.patched.links.size).toBe(0);
    }
    expect(shipped.userPath).toBeNull();
  });

  const cases: ReadonlyArray<{ name: string; user: string; check: (files: ModelFiles) => Promise<void> | void }> = [
    {
      name: "a present key patches the shipped card and says which field it set",
      user: `models:\n  - { id: ${CARD}, context_length: 400000 }\n`,
      check: async (files) => {
        expect(window(await resolved(files, LINK))).toBe(400_000);
        expect([...(files.patched.models.get(CARD) ?? [])]).toEqual(["context_length"]);
        expect(files.labModels.find((card) => card.id === CARD)?.name).toBe("Claude Haiku 5.5");
      },
    },
    {
      name: "a link patch replaces one field and keeps the rest of the row",
      user: `links:\n  - { id: "${LINK}", context_length: 200000 }\n`,
      check: async (files) => {
        expect(window(await resolved(files, LINK))).toBe(200_000);
        expect(files.providerModels.find((model) => model.key === "haiku55")?.labModelId).toBe(CARD);
        expect([...(files.patched.links.get(LINK) ?? [])]).toEqual(["context_length"]);
      },
    },
    {
      name: "a new id adds a provider and a link on it",
      user: [
        "providers:",
        "  - { id: lab-box, protocol: ollama, connection: { base_url: \"http://localhost:11434\" } }",
        "links:",
        `  - { id: "lab-box:haiku-local", model: ${CARD}, key: haikulocal }`,
        "",
      ].join("\n"),
      check: async (files) => {
        expect(files.providers.map((provider) => provider.id)).toContain("lab-box");
        expect(window(await resolved(files, "lab-box:haiku-local"))).toBe(1_000_000);
        expect(files.patched.links.size).toBe(0);
      },
    },
    {
      name: "null removes the shipped value",
      user: `links:\n  - { id: "${LINK}", key: null }\n`,
      check: (files) => {
        expect(files.providerModels.find((model) => model.id === "eu.anthropic.claude-haiku-5-5")?.key).toBeUndefined();
        expect(files.patched.links.get(LINK)?.has("key")).toBe(true);
      },
    },
    {
      name: "hidden hides a shipped row",
      user: `links:\n  - { id: "${LINK}", hidden: true }\n`,
      check: (files) => {
        expect(files.providerModels.some((model) => model.id === "eu.anthropic.claude-haiku-5-5")).toBe(false);
        expect(files.hidden.links).toEqual([LINK]);
        expect(files.orphans).toEqual([]);
      },
    },
    {
      name: "hidden on a provider hides its links with it",
      user: "providers:\n  - { id: bedrock-us, hidden: true }\n",
      check: (files) => {
        expect(files.providers.some((provider) => provider.id === "bedrock-us")).toBe(false);
        expect(files.providerModels.some((model) => model.providerId === "bedrock-us")).toBe(false);
      },
    },
    {
      name: "a patch for a row that no longer ships is kept and reported as an orphan, never fatal",
      user: "models:\n  - { id: anthropic/claude-gone-1, context_length: 10 }\nlinks:\n  - { id: \"bedrock-eu:eu.gone\", hidden: true }\n",
      check: (files) => {
        expect(files.orphans.length).toBe(2);
        expect(files.orphans.join("\n")).toContain(USER);
        expect(files.orphans.join("\n")).toContain("anthropic/claude-gone-1");
        expect(files.warnings).toEqual(expect.arrayContaining(files.orphans));
        expect(files.labModels.some((card) => card.id === "anthropic/claude-gone-1")).toBe(false);
      },
    },
  ];

  test.each(cases)("$name", async ({ user, check }) => {
    await check(merged(user));
  });

  const refusals: ReadonlyArray<{ name: string; user: string; mentions: string }> = [
    {
      name: "an unknown field in a user row",
      user: `models:\n  - { id: ${CARD}, colour: red }\n`,
      mentions: `${CARD.split("/")[1]}`,
    },
    {
      name: "a link that points at a card that does not exist",
      user: `links:\n  - { id: "${LINK}", model: anthropic/nope }\n`,
      mentions: "anthropic/nope",
    },
    {
      name: "a provider adding a modality its card lacks",
      user: `links:\n  - { id: "${LINK}", overrides: { input: { modalities: [audio] } } }\n`,
      mentions: "eu.anthropic.claude-haiku-5-5",
    },
    {
      name: "a link whose window is not a number",
      user: `links:\n  - { id: "${LINK}", context_length: lots }\n`,
      mentions: "eu.anthropic.claude-haiku-5-5",
    },
  ];

  test.each(refusals)("a user row that breaks the catalogue is refused naming the file and the row: $name", ({ user, mentions }) => {
    let message = "";
    try {
      merged(user);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain(USER);
    expect(message).toContain(mentions);
  });

  test("a user file that is not the lists is refused naming the file", () => {
    expect(() => merged("models: nope\n")).toThrow(USER);
    expect(() => merged("things: []\n")).toThrow(USER);
    expect(() => merged("models:\n  - { name: no id }\n")).toThrow(USER);
  });
});

describe("where the user file is", () => {
  test("the environment names it, and a missing file is an empty layer that keeps its path", () => {
    const dir = mkdtempSync(join(tmpdir(), "models-user-"));
    const path = join(dir, MODEL_USER_FILE);
    expect(modelFilePaths({ [MODEL_USER_ENV]: undefined }).user).toBeNull();
    expect(modelFilePaths({ [MODEL_USER_ENV]: path }).user).toBe(path);
    const paths = { ...modelFilePaths({}), user: path };
    const empty = readModelFiles(paths);
    expect(empty.userPath).toBe(path);
    expect(empty.patched.models.size).toBe(0);
    writeFileSync(path, `models:\n  - { id: ${CARD}, context_length: 400000 }\n`);
    const patched = readModelFiles(paths);
    expect(patched.userPath).toBe(path);
    expect([...(patched.patched.models.get(CARD) ?? [])]).toEqual(["context_length"]);
  });
});
