import { relative, resolve } from "node:path";
import ts from "typescript-ast";

// Derive the provider contracts from the real engine types. Zod inference is
// expanded by the checker; private modules become local declaration-only types.
// This neither executes providers nor copies their implementation into the SDK.
let cached: string | undefined;
export function providerDeclarations(givenProgram?: ts.Program): string {
  if (givenProgram === undefined && cached !== undefined) return cached;
  const sdkDir = resolve(import.meta.dir);
  const root = resolve(sdkDir, "../..");
  const sdkDirPosix = sdkDir.replaceAll("\\", "/");
  const sdkRelative = relative(root, sdkDir).replaceAll("\\", "/");
  const within = (path: string, dir: string): boolean => {
    const compare = (value: string): string => process.platform === "win32" ? value.toLowerCase() : value;
    const actual = compare(path), expected = compare(dir);
    return actual === expected || actual.startsWith(`${expected}/`);
  };
  const workspaceSource = (file: string): boolean => {
    const normalized = file.replaceAll("\\", "/");
    if (normalized.includes("/packages/") || normalized.startsWith("packages/")) return true;
    if (within(normalized, sdkRelative)) return true;
    return within(resolve(root, file).replaceAll("\\", "/"), sdkDirPosix);
  };
  const files = {
    authoring: "packages/core/src/Authoring.ts",
    cards: "packages/core/src/models/Cards.ts",
    agent: "packages/agent/src/Authoring.ts",
  };
  const program = givenProgram ?? ts.createProgram(Object.values(files).map(file => resolve(root, file)), {
    target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.Preserve,
    moduleResolution: ts.ModuleResolutionKind.Bundler, strict: true,
    skipLibCheck: true, customConditions: ["repo"], types: ["bun"],
  });
  const checker = program.getTypeChecker();
  const flags = ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.InTypeAlias | ts.TypeFormatFlags.UseFullyQualifiedType;
  const pending: ts.Symbol[] = [];
  const names = new Map<ts.Symbol, string>();
  const declarations: string[] = [];
  const exports: string[] = [];
  const unalias = (symbol: ts.Symbol): ts.Symbol => symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  const lookup = (file: string, name: string): ts.Symbol => {
    const source = program.getSourceFile(file) ?? program.getSourceFile(resolve(root, file)) ?? program.getSourceFile(file + ".ts") ?? program.getSourceFile(resolve(root, file + ".ts"));
    if (source === undefined) throw new Error(`provider SDK declaration source missing: ${file}`);
    const module = checker.getSymbolAtLocation(source);
    const symbol = module && checker.getExportsOfModule(module).find(one => one.name === name)
      || checker.getSymbolsInScope(source, ts.SymbolFlags.Type | ts.SymbolFlags.Value | ts.SymbolFlags.Alias).find(one => one.name === name);
    if (symbol === undefined) throw new Error(`provider SDK declaration missing: ${file}#${name}`);
    return unalias(symbol);
  };
  const enqueue = (symbol: ts.Symbol): string => {
    symbol = unalias(symbol);
    // AiRole has a private constructor; all contracts use the existing SDK class.
    if (symbol.name === "AiRole") return "AiRole";
    let name = names.get(symbol);
    if (name === undefined) { name = `T${names.size}`; names.set(symbol, name); pending.push(symbol); }
    return name;
  };
  const localize = (text: string): string => text.replace(/(?:typeof )?import\("([^"]+)"\)\.([A-Za-z_$][\w$]*)/g, (whole, file: string, name: string) => {
    if (!workspaceSource(file)) throw new Error(`external provider SDK declaration: ${whole}`);
    const local = enqueue(lookup(file, name));
    return whole.startsWith("typeof ") ? `typeof ${local}` : local;
  });
  const render = (type: ts.Type): string => {
    const text = checker.typeToString(type, undefined, flags);
    // Materialize schema-derived mapped/intersection types (e.g. MediaOptions)
    // rather than leaking Zod's generic implementation into public declarations.
    if (text.includes("/node_modules/") && text.includes("/zod/") && type.getProperties().length > 0) {
      if (type.getCallSignatures().length || type.getConstructSignatures().length || type.getStringIndexType() || type.getNumberIndexType()) throw new Error("unsupported schema-derived provider contract");
      return "{ " + members(type) + " }";
    }
    const context = type.aliasSymbol?.declarations?.[0] ?? type.symbol?.declarations?.[0];
    if (context !== undefined) {
      const parsed = ts.createSourceFile("contract.ts", "type Contract = " + text, ts.ScriptTarget.Latest, true);
      const edits: { start: number; end: number; name: string }[] = [];
      const visit = (node: ts.Node): void => {
        if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName)) {
          const symbol = checker.resolveName(node.typeName.text, context, ts.SymbolFlags.Type, false);
          const declaration = symbol?.declarations?.[0];
          if (symbol && declaration && (ts.isTypeAliasDeclaration(declaration) || ts.isInterfaceDeclaration(declaration) || ts.isClassDeclaration(declaration)) && workspaceSource(declaration.getSourceFile().fileName)) {
            edits.push({ start: node.typeName.getStart(parsed) - 16, end: node.typeName.end - 16, name: enqueue(symbol) });
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(parsed);
      let result = text;
      for (const edit of edits.sort((a, b) => b.start - a.start)) result = result.slice(0, edit.start) + edit.name + result.slice(edit.end);
      return localize(result);
    }
    return localize(text);
  };
  const publicProperty = (property: ts.Symbol): boolean => !(property.declarations ?? []).some(declaration => ts.getCombinedModifierFlags(declaration) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected));
  const members = (type: ts.Type): string => checker.getPropertiesOfType(type).filter(publicProperty).map(property => {
    const declaration = property.valueDeclaration ?? property.declarations?.[0];
    if (declaration === undefined) throw new Error(`missing provider SDK property declaration: ${property.name}`);
    const name = "name" in declaration && declaration.name ? (declaration.name as ts.Node).getText() : JSON.stringify(property.name);
    const readonly = ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Readonly || ts.isGetAccessorDeclaration(declaration);
    const type = checker.getTypeOfSymbolAtLocation(property, declaration);
    const optional = property.flags & ts.SymbolFlags.Optional ? "?" : "";
    if (ts.isMethodSignature(declaration) || ts.isMethodDeclaration(declaration)) {
      const signature = render(checker.getNonNullableType(type));
      const prefix = "type Signature = ";
      const source = ts.createSourceFile("signature.ts", prefix + signature, ts.ScriptTarget.Latest, true);
      const alias = source.statements[0];
      if (!alias || !ts.isTypeAliasDeclaration(alias) || !ts.isFunctionTypeNode(alias.type)) throw new Error("unsupported overloaded provider SDK method: " + property.name);
      const arrow = alias.type.getChildren(source).find(child => child.kind === ts.SyntaxKind.EqualsGreaterThanToken);
      if (!arrow) throw new Error("missing provider method arrow");
      return name + optional + signature.slice(0, arrow.getStart(source) - prefix.length) + ": " + signature.slice(arrow.end - prefix.length) + ";";
    }
    return (readonly ? "readonly " : "") + name + optional + ": " + render(type) + ";";
  }).join("\n");
  const typeExport = (file: string, name: string): void => { exports.push(`export type ${name} = ProviderSdkTypes.${enqueue(lookup(file, name))};`); };
  const valueExport = (file: string, name: string): void => {
    const symbol = lookup(file, name);
    const declaration = symbol.valueDeclaration ?? symbol.declarations?.[0];
    if (declaration === undefined) throw new Error(`missing provider SDK value: ${name}`);
    const type = checker.getTypeOfSymbolAtLocation(symbol, declaration);
    const constructors = type.getConstructSignatures();
    if (constructors.length) {
      typeExport(file, name);
      const signatures = constructors.map(signature => `new ${localize(checker.signatureToString(signature, undefined, flags))};`).join("\n");
      exports.push(`export declare const ${name}: { ${signatures} };`);
    } else {
      exports.push(`export declare const ${name}: ${render(type)};`);
    }
  };
  for (const name of ["AiModelSettings", "AiLab", "AiLabModel", "AiProvider", "AiProviderModel", "AiResolvedModel"]) typeExport(files.cards, name);
  for (const name of ["AiPricing", "AiPricingOverride"]) typeExport("packages/core/src/models/Pricing.ts", name);
  typeExport("packages/core/src/Errors.ts", "AiCallError");
  typeExport("packages/core/src/Messages.ts", "AiMessage");
  for (const name of ["BindingDeps", "IAiBinding", "ChatRoute", "ChatStreamItem", "EmbedRequest", "ChatRequest", "ChatResult", "ChatStreamChunk", "AiTurn", "Describe", "Discover", "IAiCatalogue", "MetadataRefresh", "ModelMetadataDiscovery"]) typeExport(files.authoring, name);
  for (const name of ["AiClient", "InMemoryCatalogue", "modelSettingsOf", "multimodalInEmbeddingOut", "multimodalInTextOut", "textInEmbeddingOut", "textInTextOut", "OPENAI_BASE_URL", "TRANSCRIBE_CPP", "OPENAI", "OPENROUTER", "ANTHROPIC_MESSAGES", "GEMINI_GENERATE_CONTENT"]) valueExport(files.authoring, name);
  for (const name of ["ASK_USER_QUESTION", "setDefaultRunningDelegates", "setMaxModelStreams"]) valueExport(files.agent, name);
  while (pending.length) {
    const symbol = pending.shift()!;
    const name = names.get(symbol)!;
    const type = checker.getDeclaredTypeOfSymbol(symbol);
    const declaration = symbol.declarations?.find(one => ts.isTypeAliasDeclaration(one) || ts.isInterfaceDeclaration(one) || ts.isClassDeclaration(one));
    if (declaration === undefined) throw new Error(`unsupported provider SDK type: ${symbol.name}`);
    const params = "typeParameters" in declaration ? (declaration.typeParameters as ts.NodeArray<ts.TypeParameterDeclaration> | undefined) : undefined;
    const generic = params?.length ? `<${params.map(param => localize(param.getText())).join(", ")}>` : "";
    if (ts.isInterfaceDeclaration(declaration) || ts.isClassDeclaration(declaration)) {
      const calls = type.getCallSignatures().map(signature => localize(checker.signatureToString(signature, undefined, flags)) + ";").join("\n");
      declarations.push(`interface ${name}${generic} { ${members(type)}\n${calls} }`);
    } else {
      try { declarations.push(`type ${name}${generic} = ${render(type)};`); } catch (error) { throw new Error(`provider SDK type ${symbol.name}: ${error}`, { cause: error }); }
    }
  }
  const text = `declare namespace ProviderSdkTypes {\n${declarations.join("\n")}\n}\n${exports.map(qualify).join("\n")}\nexport declare const AiTurnSchema: IZodParse<AiTurn>;\nexport declare class ModelsRegistry extends Service implements Registry<IModelEntry> {\n${registryMembers("IModelEntry")}\n}\nexport declare class ProvidersRegistry extends Service implements Registry<IProviderEntry> {\n${registryMembers("IProviderEntry")}\n}\n`;
  if (/import\(|@agent-harness\/|[A-Z]:[\/]/.test(text)) throw new Error("private provider SDK declaration escaped localization");
  if (givenProgram === undefined) cached = text;
  return text;
}

function registryMembers(entry: string): string {
  return `constructor(ctx: Context);
  register(id: string, entry: ${entry}, ctx: Context): () => void;
  get(id: string): ${entry} | undefined;
  has(id: string): boolean;
  require(id: string): ${entry};
  list(): IRegistryRow<${entry}>[];
  ids(): string[];
  readonly revision: number;`;
}

function qualify(line: string): string { return line.replace(/(?<![A-Za-z0-9_.])T[0-9]+(?![A-Za-z0-9_])/g, name => "ProviderSdkTypes." + name); }
