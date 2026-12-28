import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { HARNESS_NAME } from "@agent-harness/core/Identity";

import {
  CLIENT_SDK_NAME,
  CLIENT_SDK_OUT,
  clientSdkBuildProblems,
  clientSdkCliOut,
  clientSdkPackageManifest,
  clientSdkReleaseProblems,
  clientSdkRoot,
  releaseClientSdk,
} from "../../scripts/ClientSdkRelease";

const REPO = resolve(import.meta.dir, "../..");
const SDK_ROOT = clientSdkRoot(REPO);
const TSC_BIN = join(REPO, "node_modules", "typescript", "bin", "tsc");
const RELEASE_TIMEOUT_MS = 180_000;
const CONSUMER_TIMEOUT_MS = 60_000;
const PACKAGE_SCOPE = `@${HARNESS_NAME}`;

const temps: string[] = [];
afterAll(() => {
  for (const dir of temps.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

let released: Promise<string> | undefined;

/** Release once per test process (the declaration graph is cached by the producer). */
function releasedPackage(): Promise<string> {
  if (released === undefined) {
    const out = join(tempDir("client-sdk-release-"), "package");
    released = releaseClientSdk(out).then(() => out);
  }
  return released;
}

function installedPackage(name: string): string {
  const direct = join(REPO, "node_modules", ...name.split("/"));
  if (existsSync(direct)) return direct;
  const bunStore = join(REPO, "node_modules", ".bun");
  const prefix = `${name.replaceAll("/", "+")}@`;
  for (const entry of readdirSync(bunStore)) {
    if (!entry.startsWith(prefix)) continue;
    const candidate = join(bunStore, entry, "node_modules", ...name.split("/"));
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`missing installed package ${name}`);
}

function linkDirectory(target: string, destination: string): void {
  mkdirSync(dirname(destination), { recursive: true });
  symlinkSync(target, destination, process.platform === "win32" ? "junction" : "dir");
}

/**
 * An isolated installation outside the repository: a copy of the release and
 * only its declared published dependency (`zod`). No workspace package,
 * `repo` condition, `paths` mapping or parent `node_modules` is reachable.
 */
function makeConsumer(out: string): string {
  const consumer = tempDir("client-sdk-consumer-");
  writeFileSync(join(consumer, "package.json"), `${JSON.stringify({ name: "client-sdk-consumer", private: true, type: "module" }, null, 2)}\n`);
  cpSync(out, join(consumer, "node_modules", PACKAGE_SCOPE, "client-sdk"), { recursive: true });
  linkDirectory(installedPackage("zod"), join(consumer, "node_modules", "zod"));
  return consumer;
}

const CONSUMER_TYPES = `
import {
  AgentError, AttentionTier, WS_PATH, createAiClient, createClient, createLocalClient,
  type AgentClient, type ChatRequest, type ChatResult, type ClientOptions, type FetchLike,
  type MethodParams, type MethodResult,
} from "@agent-harness/client-sdk";
import { createFakeLocal, fail } from "@agent-harness/client-sdk/testing";

const options: ClientOptions = { baseUrl: "http://example.test", token: "t" };
const remote: AgentClient = createClient(options);
const local: AgentClient = createLocalClient(async () => ({ ok: true, data: { items: [], next_cursor: null } }));
const ai = createAiClient({ baseUrl: "http://example.test", token: "t" });
const fake = createFakeLocal({ "projects.list": { items: [], next_cursor: null } });
const error = new AgentError({ code: "x", message: "m" });
const path: string = WS_PATH;
const tier: AttentionTier = AttentionTier.NeedsInput;
const chat: ChatRequest = { model: "m", messages: [] };
const result: ChatResult = {} as ChatResult;
const params: MethodParams<"projects.list"> = {};
const methodResult: MethodResult<"projects.list"> = { items: [], nextCursor: null };
const fetchLike: FetchLike = async () => new Response("{}");
async function probe(): Promise<void> {
  await remote.projects.list();
  await local.projects.list();
  await fake.client.sessions.list({});
  console.log(ai, error, path, tier, chat, result, params, methodResult, fetchLike, fail);
}
void probe;
`;

const CONSUMER_RUNTIME = `
import { AgentError, createAiClient, createClient, createLocalClient } from "@agent-harness/client-sdk";
import { createFakeLocal, fail } from "@agent-harness/client-sdk/testing";

const remote = createClient({
  baseUrl: "http://example.test",
  token: "t",
  fetch: async (url, init) => {
    if (!String(url).endsWith("/api/v1/harness/projects")) throw new Error("unexpected url " + url);
    if ((init?.headers as Record<string, string> | undefined)?.Authorization !== "Bearer t") throw new Error("missing bearer token");
    return new Response(JSON.stringify({ ok: true, data: { items: [], next_cursor: null } }), { status: 200, headers: { "content-type": "application/json" } });
  },
});
const listed = await remote.projects.list();
if (!Array.isArray(listed.items) || listed.items.length !== 0) throw new Error("remote result");

const local = createLocalClient(async () => ({ ok: true, data: { items: [{ id: "p1" }], next_cursor: null } }));
const localListed = await local.projects.list();
if (localListed.items.length !== 1) throw new Error("local result");

const fake = createFakeLocal({ "projects.list": { items: [], next_cursor: null } });
const fakeListed = await fake.client.projects.list();
if (fakeListed.items.length !== 0) throw new Error("fake result");

const failed = await createFakeLocal({}).client.projects.list().then(() => null, (error) => error);
if (!(failed instanceof AgentError) || failed.code !== "not_scripted") throw new Error("expected AgentError not_scripted, got " + failed);

const ai = createAiClient({ baseUrl: "http://example.test", token: "t", fetch: async () => new Response(JSON.stringify({ data: [], generationId: null }), { status: 200 }) });
if (typeof ai.chat.completions.create !== "function") throw new Error("ai client");
console.log("RUNTIME_OK", fail("c").code);
`;

describe("the released client SDK package", () => {
  test("is installable ESM with explicit exports, published dependencies and the README", async () => {
    const out = await releasedPackage();
    const source = JSON.parse(readFileSync(join(SDK_ROOT, "package.json"), "utf8")) as {
      version: string;
      dependencies: Record<string, string>;
    };
    const manifest = JSON.parse(readFileSync(join(out, "package.json"), "utf8")) as {
      name: string;
      version: string;
      type: string;
      private?: unknown;
      exports: Record<string, { types?: string; default?: string; [key: string]: unknown }>;
      dependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
    };
    expect(CLIENT_SDK_NAME).toBe("@agent-harness/client-sdk");
    expect(manifest.name).toBe(CLIENT_SDK_NAME);
    expect(manifest.version).toBe(source.version);
    expect(manifest.type).toBe("module");
    expect(manifest.private).toBeUndefined();
    expect(Object.keys(manifest.exports)).toEqual([".", "./testing"]);
    expect(manifest.exports["."]).toEqual({ types: "./index.d.ts", default: "./index.js" });
    expect(manifest.exports["./testing"]).toEqual({ types: "./testing/index.d.ts", default: "./testing/index.js" });
    expect(JSON.stringify(manifest.exports)).not.toContain("*");
    const zod = source.dependencies["zod"];
    if (zod === undefined) throw new Error("source client SDK manifest has no zod dependency");
    expect(manifest.dependencies).toEqual({ zod });
    expect(manifest.peerDependencies).toBeUndefined();
    const ranges = JSON.stringify({ dependencies: manifest.dependencies, peerDependencies: manifest.peerDependencies });
    expect(ranges).not.toContain("workspace:");
    expect(ranges).not.toContain("@agent-harness/");

    for (const file of ["index.js", "index.d.ts", "testing/index.js", "testing/index.d.ts", "README.md"]) {
      expect(existsSync(join(out, file)), file).toBe(true);
    }
    expect(readFileSync(join(out, "README.md"), "utf8")).toBe(readFileSync(join(SDK_ROOT, "README.md"), "utf8"));
  }, RELEASE_TIMEOUT_MS);

  test("runtime and declarations contain no workspace, React, Bun/Node server or engine source", async () => {
    const out = await releasedPackage();
    const manifest = JSON.parse(readFileSync(join(out, "package.json"), "utf8")) as { dependencies: Record<string, string> };
    expect(clientSdkReleaseProblems(out, Object.keys(manifest.dependencies))).toEqual([]);
    const jsFiles = readdirSync(out, { recursive: true }).map(String).filter((file) => file.endsWith(".js"));
    expect(jsFiles).toContain("index.js");
    expect(jsFiles).toContain(join("testing", "index.js"));
    for (const file of jsFiles) {
      const text = readFileSync(join(out, file), "utf8");
      expect(text).not.toMatch(/\bBun\s*\.|\bprocess\s*\.\s*env\b|\brequire\s*\(/);
      expect(text).not.toMatch(/\bReact\b|react-dom|jsx-runtime/);
      expect(text).not.toMatch(/@deepseek-ai\/cordis|packages\/(?:host|core|api|kernel|storage|agent|sessions|harnesses)\//);
      expect(text).not.toMatch(new RegExp(`\\bfrom\\s*["']@${HARNESS_NAME}/`));
      expect(text).not.toMatch(/\bfrom\s*["'](?:node:|bun:|react)/);
    }
  }, RELEASE_TIMEOUT_MS);

  test("isolated consumer types resolve from `.` and `./testing` with no workspace fallback", async () => {
    const consumer = makeConsumer(await releasedPackage());
    writeFileSync(join(consumer, "consumer.ts"), CONSUMER_TYPES);
    for (const [name, moduleKind, moduleResolution] of [
      ["nodenext", "NodeNext", "NodeNext"],
      ["bundler", "Preserve", "bundler"],
    ] as const) {
      const config = `tsconfig.${name}.json`;
      writeFileSync(join(consumer, config), JSON.stringify({
        compilerOptions: {
          target: "ESNext",
          module: moduleKind,
          moduleResolution,
          lib: ["ESNext", "DOM", "DOM.Iterable"],
          types: [],
          strict: true,
          noUncheckedIndexedAccess: true,
          skipLibCheck: true,
          noEmit: true,
          verbatimModuleSyntax: true,
        },
        include: ["consumer.ts"],
      }, null, 2));
      const done = spawnSync(process.execPath, [TSC_BIN, "--noEmit", "-p", config], {
        cwd: consumer,
        encoding: "utf8",
        timeout: CONSUMER_TIMEOUT_MS,
      });
      expect(`${done.stdout ?? ""}${done.stderr ?? ""}`).toBe("");
      expect(done.status).toBe(0);
    }
    expect(readdirSync(join(consumer, "node_modules", PACKAGE_SCOPE))).toEqual(["client-sdk"]);
    expect(existsSync(join(consumer, "node_modules", PACKAGE_SCOPE, "protocol"))).toBe(false);
    expect(existsSync(join(consumer, "node_modules", PACKAGE_SCOPE, "openrouter"))).toBe(false);
  }, RELEASE_TIMEOUT_MS);

  test("isolated consumer runtime keeps remote, local and testing clients without workspace fallback", async () => {
    const consumer = makeConsumer(await releasedPackage());
    writeFileSync(join(consumer, "runtime.ts"), CONSUMER_RUNTIME);
    const done = spawnSync(process.execPath, ["runtime.ts"], {
      cwd: consumer,
      encoding: "utf8",
      timeout: CONSUMER_TIMEOUT_MS,
    });
    expect(done.stderr ?? "").toBe("");
    expect(done.status).toBe(0);
    expect((done.stdout ?? "").trim()).toBe("RUNTIME_OK c");
    expect(readdirSync(join(consumer, "node_modules", PACKAGE_SCOPE))).toEqual(["client-sdk"]);
  }, RELEASE_TIMEOUT_MS);

  test("replaces a previous release so stale artifacts do not survive", async () => {
    const out = join(tempDir("client-sdk-release-replace-"), "package");
    await releaseClientSdk(out);
    writeFileSync(join(out, "stale.js"), "export {};\n");
    mkdirSync(join(out, "chunks"), { recursive: true });
    writeFileSync(join(out, "chunks", "stale.js"), "export {};\n");
    await releaseClientSdk(out);
    expect(existsSync(join(out, "stale.js"))).toBe(false);
    expect(existsSync(join(out, "chunks", "stale.js"))).toBe(false);
    expect(existsSync(join(out, "index.js"))).toBe(true);
  }, RELEASE_TIMEOUT_MS);

  test("the build isolation check rejects engine inputs and undeclared externals", () => {
    const allowed = clientSdkBuildProblems({
      inputs: { [`sdks/${HARNESS_NAME}-client-sdk/src/index.ts`]: {} },
      outputs: { "./index.js": { imports: [{ path: "zod", external: true }, { path: "./chunks/a.js", external: false }] } },
    }, ["zod"]);
    expect(allowed).toEqual([]);

    const rejected = clientSdkBuildProblems({
      inputs: { "packages/host/src/Boot.ts": {} },
      outputs: { "./index.js": { imports: [{ path: "@agent-harness/core", external: true }] } },
    }, ["zod"]);
    expect(rejected.some((problem) => problem.includes("forbidden build input packages/host/src/Boot.ts"))).toBe(true);
    expect(rejected.some((problem) => problem.includes("undeclared external import @agent-harness/core"))).toBe(true);
  });

  test("the CLI defaults to dist/sdks/client-sdk and accepts one output folder", () => {
    expect(CLIENT_SDK_OUT).toBe("dist/sdks/client-sdk");
    expect(clientSdkCliOut([])).toBe(CLIENT_SDK_OUT);
    expect(clientSdkCliOut(["work/out"])).toBe("work/out");
    expect(() => clientSdkCliOut(["a", "b"])).toThrow();
    expect(clientSdkPackageManifest()).toContain(`"zod": "^4.6.7"`);
  });
});
