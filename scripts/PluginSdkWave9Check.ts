import { wave9Program, wave9Imports, wave9HostImports, installedWave9Paths, sdkRuntimeNames, verifyWave9ContractSyntax, WAVE9_PACKAGES, WAVE9_BINDINGS, WAVE9_HOST } from "./PluginSdkWave9Inventory";
import { sdkDeclarations } from "./PluginSdkDeclarations";
import { resolveSdkRoot } from "./PluginSdkPaths";
import ts from "typescript-ast";
import { join, resolve } from "node:path";
import { readFileSync } from "node:fs";

const ROOT = resolve(import.meta.dir, "..");

export function verifyWave9(dependencies = resolve("node_modules")): readonly ts.Diagnostic[] {
  console.log("[wave9] real host values and installed SDK import inventory");
  const sdkRoot = resolveSdkRoot("plugin", ROOT);
  const program = wave9Program(dependencies);
  const imports = wave9Imports(dependencies);
  const hostImports = wave9HostImports();
  const source = program.getSourceFile(join(sdkRoot, "src/Wave9.ts"))!;
  verifyWave9ContractSyntax(source.text);
  const owned = [source, program.getSourceFile(WAVE9_HOST)!, ...["scripts/PluginSdkWave9Check.ts", "scripts/PluginSdkWave9Inventory.ts", "scripts/PluginSdkWave6Declarations.ts", "tests/guards/PluginSdkWave9.test.ts"].map(file => program.getSourceFile(resolve(ROOT, file))!)];
  const errors = owned.flatMap(source => [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)]);
  if (errors.length) return errors;
  const checker = program.getTypeChecker();
  const unalias = (s: ts.Symbol) => s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s;
  const exportsOf = (source: ts.SourceFile) => new Map(checker.getExportsOfModule(checker.getSymbolAtLocation(source)!).map(s => [s.name, unalias(s)]));
  const sdk = exportsOf(program.getSourceFile(join(sdkRoot, "src/index.ts"))!);
  const contracts = exportsOf(source);
  const hosts = exportsOf(program.getSourceFile(WAVE9_HOST)!);
  const runtimeNames = sdkRuntimeNames(program);
  for (const row of imports) {
    const existing = sdk.get(row.name);
    if (!existing || (!row.typeOnly && (!runtimeNames.has(row.name) || !(existing.flags & ts.SymbolFlags.Value)))) throw new Error("missing public SDK import " + row.name + " in " + row.file);
  }
  let covered = 0;
  for (const [plugin, contractName] of Object.entries(WAVE9_PACKAGES)) {
    const contract = checker.getDeclaredTypeOfSymbol(contracts.get(contractName)!);
    const binding = hosts.get(WAVE9_BINDINGS[plugin as keyof typeof WAVE9_BINDINGS]);
    if (!binding?.valueDeclaration) throw new Error("missing real host " + plugin);
    const hostType = checker.getTypeOfSymbolAtLocation(binding, binding.valueDeclaration);
    const expected = new Set<string>();
    for (const row of hostImports.filter(row => row.plugin === plugin)) {
      expected.add(row.name);
      const property = contract.getProperty(row.name);
      const original = hostType.getProperty(row.name);
      if (!property?.valueDeclaration || !original?.valueDeclaration) throw new Error("missing binding " + contractName + "." + row.name);
      const originalType = checker.getTypeOfSymbolAtLocation(original, original.valueDeclaration);
      const bindingType = checker.getTypeOfSymbolAtLocation(property, property.valueDeclaration);
      if ((originalType.flags | bindingType.flags) & (ts.TypeFlags.Any | ts.TypeFlags.Unknown) || !checker.isTypeAssignableTo(originalType, bindingType) || !checker.isTypeAssignableTo(bindingType, originalType)) throw new Error("incompatible binding " + contractName + "." + row.name);
      covered++;
    }
    for (const property of contract.getProperties()) if (!expected.has(property.name)) throw new Error("extra/missing host binding " + contractName + "." + property.name);
  }
  console.log("[wave9] verified " + imports.length + " installed SDK imports; " + covered + " original host values across four contracts");
  console.log("[wave9] generate standalone declarations");
  const declarations = sdkDeclarations(program);
  if (/import\(|from ["']@agent-harness\//.test(declarations)) throw new Error("private declaration import");
  if (/export declare const (?:UiHostBindings|MarketplaceHostBindings|CouncilHostBindings|TaskBoardHostBindings|IssueService|UserPromptRefused)\b/.test(declarations)) throw new Error("type-only export became runtime declaration");
  const dir = join(sdkRoot, ".wave9-check");
  const sources = new Map([[resolve(dir, "index.d.ts"), declarations], [resolve(dir, "consumer.ts"), WAVE9_CONSUMER + WAVE9_INSTALLED_CONSUMER]]);
  const isolated: ts.CompilerOptions = {
    noEmit: true, strict: true, skipLibCheck: false, target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.Preserve, moduleResolution: ts.ModuleResolutionKind.Bundler,
    types: ["bun"], typeRoots: [resolve(dependencies, "@types")], baseUrl: dir,
    paths: { "@agent-harness/plugin-sdk": [resolve(dir, "index.d.ts")], ...installedWave9Paths(dependencies), "react": [resolve(dependencies, "@types/react/index.d.ts")], "*": [resolve(dependencies, "*")] },
  };
  const host = ts.createCompilerHost(isolated);
  const exists = host.fileExists.bind(host), read = host.readFile.bind(host), directory = host.directoryExists?.bind(host);
  host.directoryExists = path => resolve(path) === dir || directory?.(path) === true;
  host.fileExists = path => sources.has(resolve(path)) || exists(path);
  host.readFile = path => sources.get(resolve(path)) ?? read(path);
  host.getSourceFile = (file, version) => {
    const text = host.readFile(file);
    return text === undefined ? undefined : ts.createSourceFile(file, text, version, true);
  };
  console.log("[wave9] strict standalone consumer with negative cases");
  return ts.getPreEmitDiagnostics(ts.createProgram([...sources.keys()], isolated, host));
}
export const WAVE9_CONSUMER = `
import type { Context, UiHostBindings, MarketplaceHostBindings, CouncilHostBindings, TaskBoardHostBindings,
  IDynamicContext, PluginCollection, PluginScope, AiQuestionAsk, IssueService } from "./index";
declare const ui: UiHostBindings;
declare const market: MarketplaceHostBindings;
declare const council: CouncilHostBindings;
declare const board: TaskBoardHostBindings;
declare const ctx: Context;
const versions = ctx.get("versions");
versions?.register("ui_plugin", { applier: { async apply() {} } });
versions?.record("ui_plugin", "sample", {}, { source: "tool" });
versions?.restore?.("ui_plugin", "sample", 1, { author: null, note: null });
// @ts-expect-error version recording requires a source
versions?.record("ui_plugin", "sample", {}, {});
const contract: number = ui.UI_CONTRACT;
const paths: string[] = market.skillFolders("folder");
const shell = market.skillShell({ allow: ["git status"], timeoutMs: 100 });
const refused: Error & { readonly path: string } = new market.UserPromptRefused("path", "reason");
const mcp = market.bundleServerSpec("bundle", "server", {}, "folder");
if (mcp.transport.kind === "http") { const url: string = mcp.transport.url; }
const tenant: string = board.liveTenant(ctx)();
const scrubbed: string = board.scrubPatterns("text").text;
const question = council.AiAnswerSchema.safeParse({});
const service: IssueService = new board.IssueService({} as ConstructorParameters<TaskBoardHostBindings["IssueService"]>[0]);
// @ts-expect-error bindings preserve literals
const wrong: "invented" = ui.UI_CONTRACT;
// @ts-expect-error host values are readonly
ui.UI_CONTRACT = "other";
// @ts-expect-error constructor argument stays typed
new market.UserPromptRefused(42, "reason");
// @ts-expect-error dynamic context needs an allow list
market.skillShell({ timeoutMs: 100 });
// @ts-expect-error callback arguments remain typed
market.bundleServerSpec(42, "server", {}, "folder");
// @ts-expect-error scrubbing remains synchronous and structural
const invalid: number = board.scrubPatterns("text").text;
// @ts-expect-error complete contracts are required
const missing: CouncilHostBindings = {};
// @ts-expect-error host factory is absent
import { createWave9Host } from "./index";
`;
// Compile the installed implementations against generated declarations, not the engine source SDK.
export const WAVE9_INSTALLED_CONSUMER = `
import { configureUiBindings, getUiBindings } from "@agent-harness/plugin-ui/HostBindings";
import { configureMarketplaceBindings, getMarketplaceBindings } from "@agent-harness/plugin-marketplace/HostBindings";
import { configureCouncilBindings, getCouncilBindings } from "@agent-harness/plugin-council/HostBindings";
import { configureTaskBoardBindings, getTaskBoardBindings } from "@agent-harness/plugin-task-board/HostBindings";
configureUiBindings(ui);
configureMarketplaceBindings(market);
configureCouncilBindings(council);
configureTaskBoardBindings(board);
const installedUi: UiHostBindings = getUiBindings();
const installedMarket: MarketplaceHostBindings = getMarketplaceBindings();
const installedCouncil: CouncilHostBindings = getCouncilBindings();
const installedBoard: TaskBoardHostBindings = getTaskBoardBindings();
// @ts-expect-error installed configuration requires every host value
configureUiBindings({});
// @ts-expect-error installed callbacks preserve argument types
getMarketplaceBindings().skillShell({ timeoutMs: 100 });
// @ts-expect-error installed bindings retain readonly identities
getCouncilBindings().BuiltinTool = {};
// @ts-expect-error installed accessors retain their result types
const installedInvalid: number = getTaskBoardBindings().scrubPatterns("text").text;
`;
if (import.meta.main) {
  if (process.argv[2] === "--syntax") { verifyWave9ContractSyntax(readFileSync(0, "utf8")); process.exit(0); }
  const dependencies = process.argv[2] ?? resolve("node_modules");
  const errors = verifyWave9(dependencies);
  for (const error of errors) console.error((error.file ? error.file.fileName + ":" + error.start + " " : "") + ts.flattenDiagnosticMessageText(error.messageText, "\n"));
  if (errors.length) process.exit(1);
  console.log("[wave9] passed");
}
