import { describe, expect, test } from "bun:test";
import ts from "typescript-ast";
import { join, resolve } from "node:path";
import { declarationSpecifiers, sdkDeclarations } from "../../scripts/PluginSdkDeclarations";
import { resolveSdkRoot } from "../../scripts/PluginSdkPaths";

describe("SDK declaration generation", () => {
  test("shares one program across waves and caches the completed default output", () => {
    const steps: string[] = [];
    const text = sdkDeclarations(undefined, step => { steps.push(step); console.log(step); });
    expect(steps).toEqual([
      "create declaration program", "generate provider declarations",
      "generate Wave 5 declarations", "generate Waves 6–9 declarations", "assemble declarations",
    ]);
    expect(sdkDeclarations(undefined, step => steps.push(step))).toBe(text);
    expect(steps).toHaveLength(5);
    expect(declarationSpecifiers(text)).toEqual([
      "zod", "zod/v4/core", "@modelcontextprotocol/sdk/client/index.js",
      "react", "@deepseek-ai/cordis", "@deepseek-ai/cordis",
    ]);
    expect(text).not.toContain('import(');
  }, 180_000);

  test("emitted storage options compile strictly and reject invalid options", () => {
    console.log("compile isolated storage consumer with strict library checking and negative cases");
    strictConsumer("storage", `
import { openStorage } from "./index";
import type { StorageOptions } from "./index";
const defaults: StorageOptions = {};
const options: StorageOptions = {
  clock: { now: () => new Date(), sleep: async seconds => { seconds.toFixed(); }, timeZone: "UTC" },
  allowDowngrade: false, busyMs: 5000, immediate: true,
  modules: { "storage-mikro-sqlite": {} }, poolSize: 2,
  warn: message => { message.toUpperCase(); }, schema: "public",
  vectorIndex: "pgvector", pgvectorDimensions: [1536, 3072],
};
openStorage();
openStorage("sqlite:./test.db", defaults);
openStorage("postgres://localhost/test", options);
openStorage(undefined, { vectorIndex: "brute_force" });
// @ts-expect-error misspelled option is not a public storage option
const typo: StorageOptions = { busyMS: 1 };
// @ts-expect-error busyMs must be numeric
const wrongType: StorageOptions = { busyMs: "5000" };
// @ts-expect-error vector indexes are a closed union
const wrongIndex: StorageOptions = { vectorIndex: "hnsw" };
// @ts-expect-error openStorage must reject misspelled options too
openStorage(undefined, { busyMS: 1 });
// @ts-expect-error openStorage must preserve option value types
openStorage(undefined, { busyMs: "5000" });
// @ts-expect-error openStorage must preserve the vector index union
openStorage(undefined, { vectorIndex: "hnsw" });
`);
  }, 60_000);

  test("emitted harness contracts support authors and reject invalid execution", () => {
    console.log("compile isolated custom harness with precise execution, settings, context and services");
    strictConsumer("harness", `import { aiHarnessCapabilities } from "./index";
import type { IAiHarness, AiAgentContext, IAiHarnessServices, AiHarnessSignal, AcpHarness, CliHarness, AiServeTools, IAiServedTools, ServeOptions } from "./index";
type Step = Parameters<IAiHarness["run"]>[1];
type Options = Parameters<IAiHarness["run"]>[2];
type Result = Awaited<ReturnType<IAiHarness["run"]>>;
const custom: IAiHarness = {
  name: "custom", capabilities: aiHarnessCapabilities(),
  async textSettings(model, values) {
    if (values.disabled === true) return null;
    return { kind: "text" as const, modelId: model, maxOutputTokens: 8192, stopSequences: [] };
  },
  async run(context, step, { closer }) {
    context.messages.map(message => message.content);
    context.turn.spend.steps.toFixed();
    step.clock.now().toISOString();
    await closer.run({ context }, step);
    return { status: "completed", error: null, exhaustedBy: null, reason: null,
      cause: null, suspension: null, context, edge: "done" };
  },
};
declare const context: AiAgentContext, step: Step, options: Options;
declare const services: IAiHarnessServices;
services.ids();
services.cancellation.wait().then(reason => reason.toUpperCase());
services.steering?.observe(steer => { steer.message.content; });
services.files?.resolve;
const serveTools: AiServeTools | null | undefined = services.serveTools;
if (serveTools) {
  const serveOptions: ServeOptions = { name: "fixture", tools: [], call: async () => ({ kind: "completed", output: "ok", provenance: null, files: [] } as never) };
  const served: Promise<IAiServedTools> = serveTools(serveOptions);
  // @ts-expect-error a tool endpoint needs the call handler
  serveTools({ name: "fixture", tools: [] });
  // @ts-expect-error host callback returns the served endpoint
  const badServer: AiServeTools = async () => ({ stop: async () => {} });
  void served; void badServer;
}
declare const signal: AiHarnessSignal;
if (signal.signal === "model_delta") signal.delta.kind;
const result: Promise<Result> = custom.run(context, step, options);
declare const acp: AcpHarness, cli: CliHarness;
const acpResult: Promise<Result> = acp.run(context, step, options);
const cliResult: Promise<Result> = cli.run(context, step, options);
// @ts-expect-error a graph step cannot be an empty object
custom.run(context, {}, options);
// @ts-expect-error closer must be an executable node
custom.run(context, step, { closer: {} });
// @ts-expect-error concrete ACP harness preserves step requirements
acp.run(context, {}, options);
// @ts-expect-error concrete CLI harness preserves closer requirements
cli.run(context, step, { closer: {} });
// @ts-expect-error text settings must resolve to settings, a call error, or null
const badSettings: IAiHarness = { ...custom, textSettings: async () => ({ kind: "text" as const, modelId: "model", maxOutputTokens: "8192", stopSequences: [] }) };
// @ts-expect-error run must return the complete discriminated graph result
const badResult: IAiHarness = { ...custom, run: async () => ({ status: "completed" }) };
// @ts-expect-error result status is a closed union
const badStatus: Result = { status: "anything", context, edge: "done" };
// @ts-expect-error context settings retain their resolved shape
const badContext: AiAgentContext = { ...context, settings: "invalid" };
// @ts-expect-error generator must implement the owner service
const badServices: IAiHarnessServices = { ...services, generator: {} };
`);
  }, 60_000);

  test("emitted OpenCode declarations support the native plugin route", () => {
    console.log("compile isolated OpenCode consumer with native CLI lookup and ACP options");
    strictConsumer("opencode", `
import { AcpHarness, CliName, HarnessId, OPENCODE_DIALECT, cliRuntime } from "./index";
import type { AcpDialect, AcpHarnessOptions, CliRuntime } from "./index";
const id: typeof HarnessId.OpenCode = "opencode";
const dialect: AcpDialect = OPENCODE_DIALECT;
const runtime: CliRuntime = cliRuntime(CliName.OpenCode, { source: {}, platform: "win32" });
const config: AcpHarnessOptions = {
  dialect, cwd: ".", command: runtime.command, env: runtime.env, stateDir: null,
  nativeModel: true, model: "opencode/deepseek-v4.1-flash-free",
};
const harness = new AcpHarness(config);
// @ts-expect-error a native CLI name is a closed union
cliRuntime("opencode-fallback");
// @ts-expect-error OpenCode has one exact harness identity
const wrongId: typeof HarnessId.OpenCode = "other";
// @ts-expect-error executable lookup options retain their value types
cliRuntime(CliName.OpenCode, { platform: 1 });
`);
  }, 60_000);

  test("emitted Wave 9 UI registry and session project contracts compile strictly", () => {
    console.log("compile isolated Wave 9 consumer with strict library checking and negative cases");
    strictConsumer("wave9", [
      "import type { Context, ISessionUnitOfWork } from \"./index\";",
      "declare const ctx: Context;",
      "declare const uow: ISessionUnitOfWork;",
      "const project: Promise<unknown> = uow.sessionProjects.get(\"session\");",
      "ctx.ui.setRefusals(ctx, [{ path: \"plugin/manifest.json\", message: \"missing entry\" }]);",
      "// @ts-expect-error session project lookup requires a session id",
      "uow.sessionProjects.get();",
      "// @ts-expect-error session project lookup returns a promise",
      "const wrongProject: number = uow.sessionProjects.get(\"session\");",
      "// @ts-expect-error refusal path must be a string",
      "ctx.ui.setRefusals(ctx, [{ path: 42, message: \"missing\" }]);",
      "// @ts-expect-error refusal message must be a string",
      "ctx.ui.setRefusals(ctx, [{ path: \"p\", message: 42 }]);",
      "// @ts-expect-error refusal list is required",
      "ctx.ui.setRefusals(ctx, 42);",
    ].join("\n"));
  }, 60_000);
});

function strictConsumer(name: string, consumer: string): void {
  const dir = join(resolveSdkRoot("plugin"), "." + name + "-check");
  const sources = new Map([
    [resolve(dir, "index.d.ts"), sdkDeclarations()],
    [resolve(dir, "consumer.ts"), consumer],
  ]);
  const options: ts.CompilerOptions = {
    noEmit: true, strict: true, skipLibCheck: false, target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.Preserve, moduleResolution: ts.ModuleResolutionKind.Bundler,
    types: ["bun"], typeRoots: [resolve(import.meta.dir, "../../node_modules/@types")],
    baseUrl: dir, paths: {
      "react": [resolve(import.meta.dir, "../../node_modules/@types/react/index.d.ts")],
      "*": [resolve(import.meta.dir, "../../node_modules/*")],
    },
  };
  const host = ts.createCompilerHost(options);
  const fileExists = host.fileExists.bind(host), readFile = host.readFile.bind(host);
  const directoryExists = host.directoryExists?.bind(host);
  host.directoryExists = path => resolve(path) === dir || directoryExists?.(path) === true;
  host.fileExists = file => sources.has(resolve(file)) || fileExists(file);
  host.readFile = file => sources.get(resolve(file)) ?? readFile(file);
  host.getSourceFile = (file, version) => {
    const text = host.readFile(file);
    return text === undefined ? undefined : ts.createSourceFile(file, text, version, true);
  };
  const diagnostics = ts.getPreEmitDiagnostics(ts.createProgram([...sources.keys()], options, host));
  const output = ts.formatDiagnosticsWithColorAndContext(diagnostics, {
    getCurrentDirectory: () => process.cwd(), getCanonicalFileName: file => file, getNewLine: () => "\n",
  });
  expect(diagnostics, output).toHaveLength(0);
}
