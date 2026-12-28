import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { HARNESS_NAME } from "@agent-harness/core/Identity";
import ts from "typescript-ast";
import { sdkDeclarations } from "./PluginSdkDeclarations";
import { resolveSdkRoot, resolveWorkspacePackageRoot } from "./PluginSdkPaths";

const ROOT = resolve(import.meta.dir, "..");

export const WAVE8_PACKAGES = ["browser-tools", "computer-tools", "dictation", "computer-use-dictation"] as const;

/** Resolve one Wave 8 plugin source, preferring an explicitly installed package before the workspace identity. */
export function resolveWave8PluginSource(name: string, engine = process.cwd()): string {
  const packageName = "@agent-harness/plugin-" + name;
  const installed = resolve(engine, "node_modules", packageName, "src");
  if (existsSync(installed)) return installed;
  const workspace = resolveWorkspacePackageRoot(packageName, engine);
  if (!workspace.ok) throw new Error(workspace.problems.join("; "));
  return join(workspace.dir, "src");
}

/** Read engine source without executing a plugin or touching its host devices. */
export function verifyWave8(dependencies = resolve("node_modules"), engine = process.cwd()): readonly ts.Diagnostic[] {
  console.log("[wave8] generate standalone declarations");
  const declarations = sdkDeclarations();
  if (new RegExp(`import\\(|from ["']@${HARNESS_NAME}/`).test(declarations)) throw new Error("private SDK declaration dependency");
  const sdkRoot = resolveSdkRoot("plugin", ROOT);
  const dir = join(sdkRoot, ".wave8-check");
  const sdk = resolve(dir, "index.d.ts");
  const sources = new Map<string, string>([[sdk, declarations]]);
  for (const name of WAVE8_PACKAGES) {
    const sourceDir = resolveWave8PluginSource(name, engine);
    const visit = (folder: string, relative = ""): void => {
      for (const entry of readdirSync(folder, { withFileTypes: true })) {
        const path = join(folder, entry.name), target = join(relative, entry.name);
        if (entry.isDirectory()) visit(path, target);
        else if (entry.name.endsWith(".ts")) sources.set(resolve(dir, name, target), readFileSync(path, "utf8"));
      }
    };
    visit(sourceDir);
  }
  sources.set(resolve(dir, "contract.ts"), WAVE8_CONSUMER);
  const paths: Record<string, string[]> = { "@agent-harness/plugin-sdk": [sdk], "*": [resolve(dependencies, "*")] };
  const react = [join(sdkRoot, "node_modules/@types/react/index.d.ts"), resolve(dependencies, "@types/react/index.d.ts"), resolve("node_modules/@types/react/index.d.ts")].find(existsSync);
  if (react !== undefined) paths["react"] = [react];
  const options: ts.CompilerOptions = {
    noEmit: true, strict: true, skipLibCheck: false, target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.Preserve, moduleResolution: ts.ModuleResolutionKind.Bundler,
    types: ["bun"], typeRoots: [resolve(dependencies, "@types")], baseUrl: dir, paths,
  };
  const host = ts.createCompilerHost(options);
  const fileExists = host.fileExists.bind(host), readFile = host.readFile.bind(host);
  const directoryExists = host.directoryExists?.bind(host);
  host.directoryExists = path => resolve(path).startsWith(dir) || directoryExists?.(path) === true;
  host.fileExists = file => sources.has(resolve(file)) || fileExists(file);
  host.readFile = file => sources.get(resolve(file)) ?? readFile(file);
  host.getSourceFile = (file, version) => {
    const text = host.readFile(file);
    return text === undefined ? undefined : ts.createSourceFile(file, text, version, true);
  };
  console.log("[wave8] compile four consumers and negative type cases");
  return ts.getPreEmitDiagnostics(ts.createProgram([...sources.keys()], options, host));
}

export const WAVE8_CONSUMER = `
import { Context, definePlugin, ComputerUnavailableReason, ComputerActionKind, ComputerGrantMode,
  COMPUTER_CONTROLLER_LIMITS, COMPUTER_TOOL_NAMES, HostedTool, AiToolUnion, AiToolFiles, configureWave8Host } from "@agent-harness/plugin-sdk";
import type { IDictationUtterance, IComputerGeneration, IBrowserGeneration, Wave8HostBindings } from "@agent-harness/plugin-sdk";
declare const host: Wave8HostBindings;
configureWave8Host(host);
const files: AiToolFiles = new AiToolFiles("text", []);
const union: AiToolUnion = new AiToolUnion([]);
declare const hosted: HostedTool;
declare const ctx: Context;
const utterance: IDictationUtterance = { kind: "phrase", text: "stop" };
ctx.dictation.subscribe(value => { const kind: IDictationUtterance["kind"] = value.kind; });
ctx.dictationPort.stop();
ctx.computerUse.cancelAll();
const computer = ctx.computerAutomation.begin("session");
if ("unavailable" in computer) { const reason: "os" | "no_turn" | "no_controller" | "elevated_host" = computer.reason; }
else { const generation: IComputerGeneration = computer; generation.pixels("capture", { id: "caller", name: null, kind: "service" }); }
const browser = ctx.browserAutomation.begin("session");
if (!("unavailable" in browser)) { const generation: IBrowserGeneration = browser; generation.cancelAll(); }
definePlugin({ name: "bridge", inject: ["browserAutomation", "computerAutomation", "dictationPort", "dictation", "computerUse"], apply() {} });
// @ts-expect-error utterance discriminant stays closed
const invalid: IDictationUtterance = { kind: "invented", text: "stop" };
// @ts-expect-error cancellation returns a promise
const cancelled: void = ctx.computerUse.cancelAll();
// @ts-expect-error bridge port must return a generation or an unavailable result
ctx.browserAutomation.begin = () => ({});
// @ts-expect-error computer generation requires pixels
const incomplete: IComputerGeneration = {};
// @ts-expect-error constructor arguments remain typed
new AiToolUnion(42);
// @ts-expect-error file attachment schema stays typed
new AiToolFiles("text", [42]);
// @ts-expect-error hosted answer must return an asynchronous tool answer
new HostedTool({}, () => 42);
// @ts-expect-error host bindings require all three constructors
configureWave8Host({ HostedTool });
// @ts-expect-error mode stays a literal
const mode: "invented" = ComputerGrantMode.Drive;
// @ts-expect-error controller limits stay numeric literals
const limit: string = COMPUTER_CONTROLLER_LIMITS.captureBytes;
// @ts-expect-error tool names stay a fixed tuple
const tool: "invented" = COMPUTER_TOOL_NAMES[0];
`;

if (import.meta.main) {
  const errors = verifyWave8(resolve(process.argv[2] ?? "node_modules"), resolve(process.argv[3] ?? "."));
  if (errors.length) {
    console.error(ts.formatDiagnosticsWithColorAndContext(errors, { getCurrentDirectory: () => process.cwd(), getCanonicalFileName: file => file, getNewLine: () => "\n" }));
    process.exit(1);
  }
  console.log("[wave8] standalone declarations and four consumers passed");
}
