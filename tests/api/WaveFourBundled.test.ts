import { afterEach, describe, expect, test } from "bun:test";

import { BUNDLED_MODULES } from "@agent-harness/api/Modules";
import { PluginKind, PluginTrust, bootHarness, pluginKind } from "@agent-harness/kernel";
import type { IBootConfig, IKernel } from "@agent-harness/kernel";
import { resolveModel } from "@agent-harness/plugin-providers";
import * as anthropic from "@agent-harness/plugin-providers/Anthropic";
import * as bedrock from "@agent-harness/plugin-providers/Bedrock";
import * as fake from "@agent-harness/plugin-providers/Fake";
import * as google from "@agent-harness/plugin-providers/Google";
import * as local from "@agent-harness/plugin-providers/Local";
import * as ollama from "@agent-harness/plugin-providers/Ollama";
import * as openai from "@agent-harness/plugin-providers/Openai";
import * as openrouter from "@agent-harness/plugin-providers/Openrouter";
import * as stress from "@agent-harness/plugin-providers/Stress";
import * as stressDoor from "@agent-harness/plugin-providers/StressDoor";
import { defaultExtractors } from "@agent-harness/plugin-extractors";
import * as access from "@agent-harness/plugin-seams/Access";
import * as embedding from "@agent-harness/plugin-seams/Embedding";
import * as extractors from "@agent-harness/plugin-seams/Extractors";
import * as files from "@agent-harness/plugin-seams/Files";
import * as localTranscriber from "@agent-harness/plugin-seams/LocalTranscriber";
import * as screen from "@agent-harness/plugin-seams/Screen";
import * as tenant from "@agent-harness/plugin-seams/Tenant";
import * as traceStore from "@agent-harness/plugin-seams/TraceStore";
import { FileExtractors } from "@agent-harness/sessions/files/Extractor";

// Importing the API Modules entry installs the host provider/seam bindings. The
// tests use that real bootstrap and never install test-only bindings themselves.

const FAKE = "@agent-harness/plugin-providers/Fake";
const STRESS_DOOR = "@agent-harness/plugin-providers/StressDoor";
const EXTRACTORS = "@agent-harness/plugin-seams/Extractors";

const ENTRIES: readonly (readonly [module: string, name: string, entry: object])[] = [
  ["@agent-harness/plugin-providers/Anthropic", "provider-anthropic", anthropic],
  ["@agent-harness/plugin-providers/Bedrock", "provider-bedrock", bedrock],
  [FAKE, "provider-fake", fake],
  ["@agent-harness/plugin-providers/Google", "provider-google", google],
  ["@agent-harness/plugin-providers/Local", "provider-local", local],
  ["@agent-harness/plugin-providers/Ollama", "provider-ollama", ollama],
  ["@agent-harness/plugin-providers/Openai", "provider-openai", openai],
  ["@agent-harness/plugin-providers/Openrouter", "provider-openrouter", openrouter],
  ["@agent-harness/plugin-providers/Stress", "provider-stress", stress],
  [STRESS_DOOR, "stress-door", stressDoor],
  ["@agent-harness/plugin-seams/Access", "access", access],
  ["@agent-harness/plugin-seams/Embedding", "embedding", embedding],
  [EXTRACTORS, "extractors", extractors],
  ["@agent-harness/plugin-seams/Files", "files", files],
  ["@agent-harness/plugin-seams/LocalTranscriber", "localTranscriber", localTranscriber],
  ["@agent-harness/plugin-seams/Screen", "screen", screen],
  ["@agent-harness/plugin-seams/Tenant", "tenant", tenant],
  ["@agent-harness/plugin-seams/TraceStore", "traceStore", traceStore],
];

type BundledPlugin = {
  readonly default?: {
    readonly name?: string;
    readonly capabilities?: readonly string[];
  };
};

const booted: IKernel[] = [];

async function boot(plugins: IBootConfig["plugins"]): Promise<IKernel> {
  const kernel = await bootHarness({ plugins, modules: BUNDLED_MODULES });
  booted.push(kernel);
  return kernel;
}

function pluginOf(kernel: IKernel, id: string) {
  const plugin = kernel.snapshot().plugins.find((row) => row.id === id);
  if (plugin === undefined) {
    throw new Error(`the ${id} plugin did not mount`);
  }
  return plugin;
}

afterEach(async () => {
  await Promise.all(booted.splice(0).map((kernel) => kernel.dispose()));
});

describe("the bundled Wave Four provider and seam entries", () => {
  test.each(ENTRIES)("%s preserves its public entry and empty capability declaration", (module, name, entry) => {
    expect(BUNDLED_MODULES[module]).toBe(entry);
    const bundled = BUNDLED_MODULES[module] as BundledPlugin;
    expect(bundled.default).toBe((entry as typeof fake).default);
    expect(bundled.default?.name).toBe(name);
    expect(bundled.default?.capabilities).toEqual([]);
  });

  test("extractors remains a library rather than an invented bundled plugin", () => {
    expect(BUNDLED_MODULES["@agent-harness/plugin-extractors"]).toBeUndefined();
    expect(defaultExtractors().map((row) => row.name)).toEqual(["text", "docx", "pptx", "xlsx", "legacy-office", "pdf"]);
  });
});

describe("the offline fake provider through the API bootstrap", () => {
  test("registers the default provider and model and generates an offline answer", async () => {
    const kernel = await boot([{ id: "fake", module: FAKE }]);
    const plugin = pluginOf(kernel, "fake");
    expect(plugin.status).toBe("active");
    expect(plugin.trust).toBe(PluginTrust.Bundled);
    expect(pluginKind(plugin.trust)).toBe(PluginKind.Core);
    expect(plugin.capabilities).toEqual([]);
    const resolved = resolveModel(kernel.root, "fake:scripted");
    expect(resolved.providerId).toBe("fake");
    const binding = resolved.binding();
    expect(binding).toBeInstanceOf(fake.FakeBinding);
    const answer = await (binding as fake.FakeBinding).scripted.generate({ model: "scripted", messages: [{ role: "user", content: "hello" }] });
    expect(answer.choices[0]?.message.content).toBe("fake answer");
  });

  test("unmount and remount release and restore the registrations without leaking them", async () => {
    const row = { id: "fake", module: FAKE, options: { id: "wave4", model: "offline", replies: ["host answer"], embedModel: "embed" } };
    const kernel = await boot([row]);
    const old = resolveModel(kernel.root, "wave4:offline").binding();
    expect(kernel.root.models.ids().sort()).toEqual(["wave4:embed", "wave4:offline"]);
    await kernel.unmount("fake");
    expect(kernel.root.providers.ids()).toEqual([]);
    expect(kernel.root.models.ids()).toEqual([]);
    expect(() => resolveModel(kernel.root, "wave4:offline")).toThrow("not registered");
    await kernel.mount(row);
    const restored = resolveModel(kernel.root, "wave4:offline").binding() as fake.FakeBinding;
    expect(restored).not.toBe(old);
    expect((await restored.scripted.generate({ model: "offline", messages: [] })).choices[0]?.message.content).toBe("host answer");
    expect(kernel.root.providers.ids()).toEqual(["wave4"]);
  });
});

describe("the bundled extractor seam with default extractors", () => {
  test("mounts default extractors, releases them on unmount and restores them on remount", async () => {
    const kernel = await boot([{ id: "extractors", module: EXTRACTORS, options: {} }]);
    const plugin = pluginOf(kernel, "extractors");
    expect(plugin.status).toBe("active");
    expect(plugin.trust).toBe(PluginTrust.Bundled);
    expect(pluginKind(plugin.trust)).toBe(PluginKind.Core);
    expect(plugin.provides).toContain("extractors");
    const service = kernel.root.get("extractors") as extractors.ExtractorsService;
    expect(service.kind).toBe("default");
    const registry = extractors.liveExtractors(kernel.root);
    expect(registry).toBe(service.registry);
    expect(registry?.find("text/plain")?.name).toBe("text");
    expect(registry?.find("application/vnd.openxmlformats-officedocument.wordprocessingml.document")?.name).toBe("docx");

    await kernel.unmount("extractors");
    expect(extractors.liveExtractors(kernel.root)).toBeNull();
    await kernel.mount({ id: "extractors", module: EXTRACTORS, options: { defaults: false } });
    const empty = kernel.root.get("extractors") as extractors.ExtractorsService;
    expect(empty.kind).toBe("empty");
    expect(empty.registry.find("text/plain")).toBeUndefined();

    await kernel.unmount("extractors");
    await kernel.mount({ id: "extractors", module: EXTRACTORS, options: {} });
    const restored = kernel.root.get("extractors") as extractors.ExtractorsService;
    expect(restored.kind).toBe("default");
    expect(restored.registry.find("text/plain")?.name).toBe("text");
    await kernel.unmount("extractors");
    expect(extractors.liveExtractors(kernel.root)).toBeNull();
  });

  test("accepts a host-supplied extractor registry and preserves its object identity", async () => {
    const registry = new FileExtractors();
    const kernel = await boot([{ id: "extractors", module: EXTRACTORS, options: { source: () => registry } }]);
    expect((kernel.root.get("extractors") as extractors.ExtractorsService).kind).toBe("custom");
    expect(extractors.liveExtractors(kernel.root)).toBe(registry);
  });
});

describe("stress providers remain explicit opt-in entries", () => {
  test("StressDoor waits for auth without creating a provider or driver credential", async () => {
    const kernel = await boot([{ id: "door", module: STRESS_DOOR }]);
    expect(pluginOf(kernel, "door").status).toBe("pending");
    expect(kernel.root.get("auth")).toBeUndefined();
    expect(kernel.root.providers.ids()).toEqual([]);
  });

  test("booting the offline fake provider and extractor seam does not auto-register stress providers", async () => {
    const kernel = await boot([
      { id: "fake", module: FAKE },
      { id: "extractors", module: EXTRACTORS, options: {} },
    ]);
    expect(kernel.root.providers.ids()).toEqual(["fake"]);
    expect(kernel.root.models.ids()).toEqual(["fake:scripted"]);
  });
});
