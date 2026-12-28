import { readdirSync, readFileSync } from "node:fs";
import { resolve, join, dirname } from "node:path";
import ts from "typescript-ast";

import { resolveSdkRoot } from "./PluginSdkPaths";

export const WAVE9_PACKAGES = { ui: "UiHostBindings", marketplace: "MarketplaceHostBindings", council: "CouncilHostBindings", "task-board": "TaskBoardHostBindings" } as const;
export const WAVE9_HOST = resolve(import.meta.dir, "../packages/host/src/WaveNineBindings.ts");
export const WAVE9_BINDINGS = { ui: "uiBindings", marketplace: "marketplaceBindings", council: "councilBindings", "task-board": "taskBoardBindings" } as const;
type Wave9Plugin = keyof typeof WAVE9_PACKAGES;
type ImportRow = { plugin: Wave9Plugin; file: string; module: string; name: string; typeOnly: boolean };

/** Resolve installed public type exports, including explicit subpaths; never a removed workspace source. */
export function installedWave9Paths(dependencies = resolve("node_modules")): Record<string, string[]> {
  const paths: Record<string, string[]> = {};
  for (const plugin of Object.keys(WAVE9_PACKAGES)) {
    const name = "@agent-harness/plugin-" + plugin;
    const root = resolve(dependencies, name);
    const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    if (manifest.name !== name) throw new Error("wrong installed package " + name);
    for (const [subpath, entry] of Object.entries(manifest.exports as Record<string, string | { types?: string }>)) {
      const target = typeof entry === "string" ? entry : entry.types;
      if (!target) throw new Error("missing installed type export " + name + subpath);
      paths[name + (subpath === "." ? "" : subpath.slice(1))] = [resolve(root, target)];
    }
    if (!paths[name + "/HostBindings"]) throw new Error("missing installed HostBindings " + name);
  }
  return paths;
}

/** Inventory the actual supplied values rather than reconstructing pre-cutover plugin imports. */
export function wave9HostImports(text = readFileSync(WAVE9_HOST, "utf8")): ImportRow[] {
  const source = ts.createSourceFile(WAVE9_HOST, text, ts.ScriptTarget.Latest, true);
  const imports = new Map<string, { module: string; name: string }>();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const clause = statement.importClause;
    if (clause?.isTypeOnly || !clause?.namedBindings || !ts.isNamedImports(clause.namedBindings)) continue;
    for (const item of clause.namedBindings.elements) if (!item.isTypeOnly) imports.set(item.name.text, { module: statement.moduleSpecifier.text, name: (item.propertyName ?? item.name).text });
  }
  const result: ImportRow[] = [];
  for (const [plugin, binding] of Object.entries(WAVE9_BINDINGS)) {
    const declarations = source.statements.flatMap(statement => ts.isVariableStatement(statement) ? [...statement.declarationList.declarations] : []);
    const found = declarations.filter(declaration => ts.isIdentifier(declaration.name) && declaration.name.text === binding);
    const initializer = found.length === 1 ? found[0]!.initializer : undefined;
    const contract = WAVE9_PACKAGES[plugin as Wave9Plugin];
    if (!initializer || !ts.isSatisfiesExpression(initializer) || initializer.type.getText(source) !== contract || !ts.isObjectLiteralExpression(initializer.expression)) throw new Error("missing explicit host object " + binding);
    const names = new Set<string>();
    for (const property of initializer.expression.properties) {
      if (!ts.isShorthandPropertyAssignment(property)) throw new Error("host must supply original named values: " + binding);
      const name = property.name.text;
      const original = imports.get(name);
      if (!original || original.name !== name || !original.module.startsWith("@agent-harness/")) throw new Error("missing original host import " + name);
      if (names.has(name)) throw new Error("duplicate host binding " + name);
      names.add(name);
      result.push({ plugin: plugin as Wave9Plugin, file: WAVE9_HOST, ...original, typeOnly: false });
    }
    if (!names.size) throw new Error("empty host object " + binding);
  }
  return result;
}

/** Installed plugins now consume the SDK; this inventory also proves each package was visited. */
export function wave9Imports(dependencies = resolve("node_modules")): ImportRow[] {
  const paths = installedWave9Paths(dependencies);
  const result: ImportRow[] = [];
  for (const plugin of Object.keys(WAVE9_PACKAGES) as Wave9Plugin[]) {
    const start = result.length;
    const visit = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const file = join(dir, entry.name);
        if (entry.isDirectory()) visit(file);
        else if (/.tsx?$/.test(file)) {
          const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
          for (const statement of source.statements) {
            if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
            const module = statement.moduleSpecifier.text;
            if (!module.startsWith("@agent-harness/")) continue;
            if (module !== "@agent-harness/plugin-sdk") throw new Error("private installed import " + module + " in " + file);
            const clause = statement.importClause;
            if (!clause?.namedBindings || !ts.isNamedImports(clause.namedBindings)) throw new Error("unsupported import: " + file);
            for (const item of clause.namedBindings.elements) result.push({ plugin, file, module, name: (item.propertyName ?? item.name).text, typeOnly: clause.isTypeOnly || item.isTypeOnly });
          }
        }
      }
    };
    visit(dirname(paths["@agent-harness/plugin-" + plugin + "/HostBindings"]![0]!));
    if (result.length === start || !result.slice(start).some(row => row.name === WAVE9_PACKAGES[plugin] && row.typeOnly)) throw new Error("empty installed SDK inventory " + plugin);
  }
  return result;
}
export function wave9Program(dependencies = resolve("node_modules")) {
  const root = resolve(import.meta.dir, "..");
  const sdkRoot = resolveSdkRoot("plugin", root);
  const roots = [
    resolve(root, "packages/core/src/Authoring.ts"), resolve(root, "packages/core/src/models/Cards.ts"),
    resolve(root, "packages/agent/src/Authoring.ts"), resolve(root, "packages/storage/src/Storage.ts"),
    ...["index.ts", "Wave5.ts", "Wave6.ts", "Wave7.ts", "Wave8.ts", "Wave9.ts"].map(file => join(sdkRoot, "src", file)),
    WAVE9_HOST,
    resolve(root, "scripts/PluginSdkWave9Check.ts"), resolve(root, "scripts/PluginSdkWave9Inventory.ts"),
    resolve(root, "tests/guards/PluginSdkWave9.test.ts"),
  ];
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.Preserve,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    skipLibCheck: true,
    customConditions: ["repo"],
    types: ["bun"],
    baseUrl: root,
    paths: installedWave9Paths(dependencies),
  };
  return ts.createProgram(roots, options);
}
if (import.meta.main) {
  console.log(JSON.stringify({ host: wave9HostImports(), installed: wave9Imports(process.argv[2]) }, null, 2));
}
/** Follow syntax as well as symbols: `export type` of a class/enum is not a value. */
export function sdkRuntimeNames(program: ts.Program): ReadonlySet<string> {
  const checker = program.getTypeChecker();
  const visit = (source: ts.SourceFile, seen = new Set<string>()): Set<string> => {
    if (seen.has(source.fileName)) return new Set();
    seen.add(source.fileName);
    const names = new Set<string>();
    for (const statement of source.statements) {
      if (ts.isExportDeclaration(statement)) {
        if (statement.isTypeOnly) continue;
        if (statement.exportClause && ts.isNamedExports(statement.exportClause)) {
          for (const item of statement.exportClause.elements) if (!item.isTypeOnly) names.add(item.name.text);
        } else if (statement.moduleSpecifier) {
          const module = checker.getSymbolAtLocation(statement.moduleSpecifier);
          const target = module?.declarations?.find(ts.isSourceFile);
          if (target) for (const name of visit(target, seen)) names.add(name);
        }
      } else if (ts.canHaveModifiers(statement) && ts.getModifiers(statement)?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) {
        if (ts.isVariableStatement(statement)) {
          for (const d of statement.declarationList.declarations) if (ts.isIdentifier(d.name)) names.add(d.name.text);
        } else if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name) names.add(statement.name.text);
      }
    }
    return names;
  };
  const root = resolve(import.meta.dir, "..");
  return visit(program.getSourceFile(join(resolveSdkRoot("plugin", root), "src/index.ts"))!);
}
export function verifyWave9ContractSyntax(text: string): void {
  const source = ts.createSourceFile("Wave9.ts", text, ts.ScriptTarget.Latest, true);
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement) && !statement.importClause?.isTypeOnly) throw new Error("runtime import");
    if (ts.isExportDeclaration(statement) && !statement.isTypeOnly) throw new Error("runtime export");
    if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement) && !ts.isInterfaceDeclaration(statement) && !ts.isTypeAliasDeclaration(statement)) throw new Error("runtime declaration");
  }
  for (const contract of Object.values(WAVE9_PACKAGES)) {
    const declaration = source.statements.find(statement => ts.isInterfaceDeclaration(statement) && statement.name.text === contract) as ts.InterfaceDeclaration | undefined;
    if (!declaration?.members.length) throw new Error("missing/empty contract " + contract);
    const seen = new Set<string>();
    for (const member of declaration.members) {
      if (!ts.isPropertySignature(member) || !member.type || member.questionToken || !member.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ReadonlyKeyword)) throw new Error("required readonly binding");
      const name = member.name.getText(source);
      if (seen.has(name)) throw new Error("duplicate binding " + name);
      seen.add(name);
    }
  }
  if (text.includes("@agent-harness/plugin-")) throw new Error("sibling implementation import");
}
