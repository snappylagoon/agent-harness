import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { createHost } from "@agent-harness/host";
import type { HostOptions, IHost } from "@agent-harness/host";
import { testConnection } from "@agent-harness/plugin-models";
import type { ModelsFiles } from "@agent-harness/plugin-models/ModelsFiles";

// The model catalogue's user layer through the host (`model_catalogue.read`, `.apply`, `.test`): rows with disabled and refused ones, an edit checked by the real
// parser before anything is written and shown by `models` at once, a reset to the shipped value, and a connection test that never calls a model.

const ROOT = resolve(import.meta.dir, "..", "..");
const CARD = "anthropic/claude-haiku-5-5";
const LINK = "bedrock-eu:eu.anthropic.claude-haiku-5-5";
const NEW_LINK = "bedrock-eu:eu.anthropic.edited-1";
const KEY = "sk-abcdefghijklmnopqrstuvwxyz0123";

const dirs: string[] = [];
const hosts: IHost[] = [];
const servers: { stop(force?: boolean): unknown }[] = [];

type Opened = { readonly host: IHost; readonly user: string };

async function open(userText?: string, withModels = true): Promise<Opened> {
  const dir = mkdtempSync(join(tmpdir(), "host-catalogue-"));
  dirs.push(dir);
  mkdirSync(join(dir, "app"));
  const user = join(dir, "app", "models.user.yaml");
  if (userText !== undefined) {
    writeFileSync(user, userText);
  }
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      ...(withModels
        ? [{ id: "models", module: "@agent-harness/plugin-models/Catalogue", options: { labs: join(ROOT, "tests", "fixtures", "model-catalogue", "bedrock-model_labs.yaml"), providers: join(ROOT, "tests", "fixtures", "model-catalogue", "bedrock-model_providers.yaml"), user } }]
        : []),
      ...(withModels ? [{ id: "bedrock", module: "@agent-harness/plugin-providers/Bedrock" }] : []),
    ] as never,
    embedding: "none",
    loops: { embedding: false, files: false, recovery: false, turns: false } as never,
  } as Partial<HostOptions> as HostOptions);
  hosts.push(host);
  return { host, user };
}

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const server of servers.splice(0)) {
    server.stop(true);
  }
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // a file the OS still holds is a temp file: left for it
    }
  }
});

const cardOf = async (host: IHost) => (await host.modelCatalogueRead({ kind: "model", id: CARD })).models[0]!;
const thrown = async (run: () => Promise<unknown>): Promise<Error & { code?: string }> => {
  try {
    await run();
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected a refusal");
};

describe("model_catalogue.read", () => {
  test("lists the four lists with their origin, and a disabled refused row that models.list hides", async () => {
    const { host } = await open(
      `links:\n  - id: "bedrock-eu:disabled.one"\n    model: ${CARD}\n    enabled: false\n    overrides: { defaults: { max_output_tokens: 99999999 } }\n`,
    );
    const rows = await host.modelCatalogueRead({});
    expect(rows.labs.length).toBeGreaterThan(0);
    expect(rows.providers.find((row) => row.id === "bedrock-eu")).toMatchObject({ origin: "shipped", hidden: false, enabled: true, refused: null });
    const link = rows.links.find((row) => row.id === "bedrock-eu:disabled.one")!;
    expect(link).toMatchObject({ origin: "user", enabled: false });
    expect(link.refused).toContain("max_output_tokens");
    expect((await host.models()).some((offering) => offering.address === "bedrock-eu:disabled.one")).toBe(false);
  });

  test("a link says which layer each field comes from; filtering by kind and id gives one row", async () => {
    const { host } = await open();
    const only = await host.modelCatalogueRead({ kind: "link", id: LINK });
    expect([only.labs.length, only.models.length, only.providers.length, only.links.length]).toEqual([0, 0, 0, 1]);
    expect(only.links[0]!.inherited).toMatchObject({ "input.max_tokens": "model", "defaults.max_output_tokens": "provider_default" });
  });

  test("a host with no user file answers models_not_configured", async () => {
    const { host } = await open(undefined, false);
    expect(await thrown(() => host.modelCatalogueRead({}))).toMatchObject({ code: "models_not_configured" });
  });
});

describe("model_catalogue.apply", () => {
  test("writes the user file, shows in models at once, and answers the touched rows", async () => {
    const { host, user } = await open();
    const { rows } = await host.modelCatalogueApply({ ops: [{ kind: "link", op: "upsert", id: NEW_LINK, patch: { model: CARD, key: "edited1" } }] });
    expect(rows.map((row) => row.id)).toEqual([NEW_LINK]);
    expect(rows[0]).toMatchObject({ origin: "user", refused: null });
    expect(readFileSync(user, "utf8")).toContain(NEW_LINK);
    expect((await host.models()).some((offering) => offering.address === NEW_LINK)).toBe(true);
  });

  test("a patch of a shipped card shows as patched, and reset restores the shipped value", async () => {
    const { host, user } = await open();
    const shipped = (await cardOf(host)).fields["context_length"];
    await host.modelCatalogueApply({ ops: [{ kind: "model", op: "upsert", id: CARD, patch: { context_length: 12345 } }] });
    expect(await cardOf(host)).toMatchObject({ origin: "patched", fields: { context_length: 12345 } });
    await host.modelCatalogueApply({ ops: [{ kind: "model", op: "reset", id: CARD }] });
    expect(await cardOf(host)).toMatchObject({ origin: "shipped", fields: { context_length: shipped } });
    expect(readFileSync(user, "utf8")).not.toContain(CARD);
  });

  test("hide hides a shipped row and deletes a user row", async () => {
    const { host } = await open();
    await host.modelCatalogueApply({ ops: [{ kind: "link", op: "upsert", id: NEW_LINK, patch: { model: CARD } }] });
    await host.modelCatalogueApply({
      ops: [
        { kind: "link", op: "hide", id: NEW_LINK },
        { kind: "link", op: "hide", id: LINK },
      ],
    });
    const links = (await host.modelCatalogueRead({})).links;
    expect(links.find((row) => row.id === NEW_LINK)).toBeUndefined();
    expect(links.find((row) => row.id === LINK)).toMatchObject({ hidden: true, origin: "patched" });
  });

  test.each([
    ["a field the file does not have", { kind: "link", op: "upsert", id: LINK, patch: { colour: "red" } }, "colour"],
    ["a value out of range", { kind: "link", op: "upsert", id: LINK, patch: { context_length: -5 } }, "context_length"],
    ["a link whose default the model cannot honour", { kind: "link", op: "upsert", id: LINK, patch: { overrides: { defaults: { max_output_tokens: 99999999 } } } }, "max_output_tokens"],
    ["a key typed in place of a reference", { kind: "provider", op: "upsert", id: "bedrock-eu", patch: { credential_ref: KEY } }, "looks like a key"],
  ])("%s is model_invalid, names the row, and writes nothing", async (_what, op, named) => {
    const { host, user } = await open();
    const error = await thrown(() => host.modelCatalogueApply({ ops: [{ kind: "model", op: "upsert", id: CARD, patch: { context_length: 777 } }, op as never] }));
    expect(error).toMatchObject({ code: "model_invalid" });
    expect(error.message).toContain(named);
    expect(error.message).not.toContain(KEY);
    expect(existsSync(user)).toBe(false);
    expect((await cardOf(host)).origin).toBe("shipped");
  });
});

describe("model_catalogue.test", () => {
  test("an Ollama provider and link are checked with /api/tags and /api/show only: no model is called", async () => {
    const hits: string[] = [];
    const server = Bun.serve({
      port: 0,
      fetch(request) {
        const path = new URL(request.url).pathname;
        hits.push(`${request.method} ${path}`);
        return path === "/api/tags" ? Response.json({ models: [] }) : path === "/api/show" ? Response.json({}) : new Response("no", { status: 500 });
      },
    });
    servers.push(server);
    const { host } = await open();
    await host.modelCatalogueApply({
      ops: [
        { kind: "provider", op: "upsert", id: "local-ollama", patch: { protocol: "ollama", connection: { base_url: `http://127.0.0.1:${server.port}` } } },
        { kind: "link", op: "upsert", id: "local-ollama:tiny", patch: { overrides: { input: { modalities: ["text"], max_tokens: 4096 }, output: { modalities: ["text"], max_tokens: 1024, streaming: true } } } },
      ],
    });
    const provider = await host.modelCatalogueTest({ provider: "local-ollama" });
    expect(provider).toMatchObject({ ok: true, checks: [{ name: "reachable", ok: true }] });
    const link = await host.modelCatalogueTest({ link: "local-ollama:tiny" });
    expect(link.checks.map((check) => check.name)).toEqual(["reachable", "installed"]);
    expect(hits).toEqual(["GET /api/tags", "GET /api/tags", "POST /api/show"]);
  });

  test("a provider and a link together, or neither, or an unknown one is model_invalid", async () => {
    const { host } = await open();
    for (const input of [{}, { provider: "bedrock-eu", link: LINK }, { provider: "nope" }, { link: "nope:x" }]) {
      expect(await thrown(() => host.modelCatalogueTest(input))).toMatchObject({ code: "model_invalid" });
    }
  });

  test("Bedrock: the credential chain and the region endpoint are asked (fakes), a credentials failure is a failed check", async () => {
    const { host } = await open();
    const files = host.kernel.root.get("modelsFiles" as never) as unknown as ModelsFiles;
    const urls: string[] = [];
    const fakeFetch = (async (url: string) => {
      urls.push(String(url));
      return new Response("", { status: 403 });
    }) as unknown as typeof fetch;
    const ok = await testConnection(files, { link: LINK }, { fetch: fakeFetch, credentials: async () => undefined });
    expect(ok).toMatchObject({ ok: true });
    expect(ok.checks.map((check) => check.name)).toEqual(["credentials", "endpoint", "listing"]);
    expect(urls).toEqual(["https://bedrock-runtime.eu-west-1.amazonaws.com/"]);
    const bad = await testConnection(
      files,
      { provider: "bedrock-eu" },
      {
        fetch: fakeFetch,
        credentials: async () => {
          throw new Error("no credentials");
        },
      },
    );
    expect(bad.ok).toBe(false);
    expect(bad.checks[0]).toMatchObject({ name: "credentials", ok: false, detail: "no credentials" });
  });
});
