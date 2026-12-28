import { relative, resolve } from "node:path";
import ts from "typescript-ast";

// Derive data/tool contracts from the real engine types. Zod inference is
// expanded by the checker; private modules become local declaration-only types.
// This neither executes providers nor copies their implementation into the SDK.
let cached: string | undefined;
export function wave5Declarations(givenProgram?: ts.Program): string {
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
    authoring: relative(root, resolve(sdkDir, "src/Wave5.ts")).replaceAll("\\", "/"),
  };
  const program = givenProgram ?? ts.createProgram(Object.values(files).map(file => resolve(root, file)), {
    target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.Preserve,
    moduleResolution: ts.ModuleResolutionKind.Bundler, strict: true,
    skipLibCheck: true, customConditions: ["repo"], types: ["bun"],
  });
  const authoring = program.getSourceFile(resolve(root, files.authoring));
  if (!authoring) throw new Error("missing Wave 5 authoring source");
  const errors = [...program.getSyntacticDiagnostics(authoring), ...program.getSemanticDiagnostics(authoring)];
  if (errors.length) throw new Error("invalid Wave 5 source contracts: " + errors.map(error => ts.flattenDiagnosticMessageText(error.messageText, " ")).join("; "));
  const checker = program.getTypeChecker();
  const flags = ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.InTypeAlias | ts.TypeFormatFlags.UseFullyQualifiedType;
  const pending: ts.Symbol[] = [];
  const names = new Map<ts.Symbol, string>();
  const declarations: string[] = [];
  const exports: string[] = [];
  const unalias = (symbol: ts.Symbol): ts.Symbol => symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  // Preserve schema identity across the SDK and the plugin's installed Zod.
  // Only public peer exports are referenced; no Zod implementation is bundled.
  const peers = new Map<ts.Symbol, string>();
  const collectPeer = (module: ts.Symbol, prefix: string, seen = new Set<ts.Symbol>()): void => {
    module = unalias(module);
    if (seen.has(module)) return;
    seen.add(module);
    for (const exported of checker.getExportsOfModule(module)) {
      const target = unalias(exported);
      if (!peers.has(target)) peers.set(target, prefix + "." + exported.name);
      if (target.flags & ts.SymbolFlags.NamespaceModule) collectPeer(target, prefix + "." + exported.name, seen);
    }
  };
  for (const [specifier, prefix] of [["zod", "Zod"], ["zod/v4/core", "ZodCore"]] as const) {
    const path = ts.resolveModuleName(specifier, resolve(root, files.authoring), program.getCompilerOptions(), ts.sys).resolvedModule?.resolvedFileName;
    const source = path && program.getSourceFile(path);
    const module = source && checker.getSymbolAtLocation(source);
    if (!module) throw new Error("missing SDK type peer " + specifier);
    collectPeer(module, prefix);
  }
  const lookup = (file: string, name: string): ts.Symbol => {
    const resolved = ts.resolveModuleName(file, resolve(root, files.authoring), program.getCompilerOptions(), ts.sys).resolvedModule?.resolvedFileName;
    const source = [file, resolve(root, file), file + ".ts", resolve(root, file + ".ts"), file + ".d.ts", file + ".d.cts", ...(resolved ? [resolved] : [])].map(path => program.getSourceFile(path)).find(Boolean);
    if (!source) throw new Error("Wave 5 SDK declaration source missing: " + file);
    const parts = name.split(".");
    const module = checker.getSymbolAtLocation(source);
    let symbol = module && checker.getExportsOfModule(module).find(one => one.name === parts[0])
      || checker.getSymbolsInScope(source, ts.SymbolFlags.Type | ts.SymbolFlags.Value | ts.SymbolFlags.Alias).find(one => one.name === parts[0]);
    for (const part of parts.slice(1)) symbol = symbol && checker.getExportsOfModule(unalias(symbol)).find(one => one.name === part);
    if (!symbol) throw new Error("Wave 5 SDK declaration missing: " + file + "#" + name);
    return unalias(symbol);
  };

  const enqueue = (symbol: ts.Symbol): string => {
    symbol = unalias(symbol);
    const peer = peers.get(symbol);
    if (peer) return peer;
    if (symbol.declarations?.some(declaration => declaration.getSourceFile().fileName.replaceAll("\\", "/").includes("/zod/"))) throw new Error("non-public Zod type in SDK: " + symbol.name);
    // Existing SDK types retain their shared identity.
    if (["AiRole", "Context", "Service", "ISessionUnitOfWork", "SessionEnv"].includes(symbol.name)) return symbol.name;
    let name = names.get(symbol);
    if (name === undefined) { name = `T${names.size}`; names.set(symbol, name); pending.push(symbol); }
    return name;
  };
  const localize = (text: string): string => text.replace(/(?:typeof )?import\("([^"]+)"\)\.([A-Za-z_$][\w$]*)/g, (whole, file: string, name: string) => {
    if (!workspaceSource(file) && !file.replaceAll("\\", "/").includes("/zod/")) throw new Error(`external Wave 5 SDK declaration: ${whole}`);
    const local = enqueue(lookup(file, name));
    return whole.startsWith("typeof ") ? `typeof ${local}` : local;
  });
  const render = (type: ts.Type): string => {
    const text = checker.typeToString(type, undefined, flags);
    // Materialize schema-derived mapped/intersection types (e.g. MediaOptions)
    // rather than leaking Zod's generic implementation into public declarations.
    if (text.includes("/node_modules/") && text.includes("/zod/") && type.getProperties().length > 0 && !type.getProperty("_zod") && !type.getCallSignatures().length && !type.getConstructSignatures().length && !type.getStringIndexType() && !type.getNumberIndexType()) {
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
    if (declaration === undefined) {
      const fallback = program.getSourceFile(resolve(root, files.authoring))!;
      const optional = property.flags & ts.SymbolFlags.Optional ? "?" : "";
      return JSON.stringify(property.name) + optional + ": " + render(checker.getTypeOfSymbolAtLocation(property, fallback)) + ";";
    }
    const name = "name" in declaration && declaration.name ? (declaration.name as ts.Node).getText() : JSON.stringify(property.name);
    const readonly = ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Readonly || ts.isGetAccessorDeclaration(declaration);
    const type = checker.getTypeOfSymbolAtLocation(property, declaration);
    const optional = property.flags & ts.SymbolFlags.Optional ? "?" : "";
    if (ts.isMethodSignature(declaration) || ts.isMethodDeclaration(declaration)) {
      if (declaration.type && declaration.typeParameters?.length && declaration.parameters.every(param => param.type !== undefined && param.initializer === undefined && ts.isIdentifier(param.name))) {
        return sourceType(ts.factory.createMethodSignature(undefined, declaration.name, declaration.questionToken, declaration.typeParameters, declaration.parameters, declaration.type));
      }
      const signature = render(checker.getNonNullableType(type));
      const prefix = "type Signature = ";
      const source = ts.createSourceFile("signature.ts", prefix + signature, ts.ScriptTarget.Latest, true);
      const alias = source.statements[0];
      if (!alias || !ts.isTypeAliasDeclaration(alias) || !ts.isFunctionTypeNode(alias.type)) throw new Error("unsupported overloaded Wave 5 SDK method: " + property.name);
      const arrow = alias.type.getChildren(source).find(child => child.kind === ts.SyntaxKind.EqualsGreaterThanToken);
      if (!arrow) throw new Error("missing Wave 5 method arrow");
      return name + optional + signature.slice(0, arrow.getStart(source) - prefix.length) + ": " + signature.slice(arrow.end - prefix.length) + ";";
    }
    return (readonly ? "readonly " : "") + name + optional + ": " + render(type) + ";";
  }).join("\n");
  const printer = ts.createPrinter({ removeComments: true });
  const sourceType = (node: ts.Node): string => {
    const result = ts.transform(node, [context => rootNode => {
      const visit: ts.Visitor = current => {
        if (ts.isParameter(current) && current.initializer) {
          return ts.factory.updateParameterDeclaration(current, undefined, current.dotDotDotToken, ts.isIdentifier(current.name) ? current.name : ts.factory.createIdentifier("arg" + current.pos), current.questionToken ?? ts.factory.createToken(ts.SyntaxKind.QuestionToken), ts.visitNode(current.type, visit) as ts.TypeNode | undefined, undefined);
        }
        if (ts.isTypeReferenceNode(current) || ts.isTypeQueryNode(current)) {
          const entity = ts.isTypeReferenceNode(current) ? current.typeName : current.exprName;
          const symbol = checker.getSymbolAtLocation(entity);
          const target = symbol && unalias(symbol);
          const file = target?.declarations?.[0]?.getSourceFile().fileName.replaceAll("\\", "/");
          if (target && file && (workspaceSource(file) || file.includes("/zod/"))) {
            // Type parameters belong to their containing declaration, not the graph.
            if (!(target.flags & ts.SymbolFlags.TypeParameter)) {
              const local = ts.factory.createIdentifier(enqueue(target));
              const args = ts.visitNodes(current.typeArguments, visit) as ts.NodeArray<ts.TypeNode> | undefined;
              return ts.isTypeQueryNode(current) ? ts.factory.createTypeQueryNode(local, args) : ts.factory.createTypeReferenceNode(local, args);
            }
          }
        }
        if (ts.isExpressionWithTypeArguments(current)) {
          const symbol = checker.getSymbolAtLocation(current.expression);
          const target = symbol && unalias(symbol);
          const file = target?.declarations?.[0]?.getSourceFile().fileName.replaceAll("\\", "/");
          if (target && file && (workspaceSource(file) || file.includes("/zod/"))) {
            return ts.factory.updateExpressionWithTypeArguments(current, ts.factory.createIdentifier(enqueue(target)), ts.visitNodes(current.typeArguments, visit) as ts.NodeArray<ts.TypeNode> | undefined);
          }
        }
        if (ts.isComputedPropertyName(current) && ts.isIdentifier(current.expression)) {
          const symbol = checker.getSymbolAtLocation(current.expression);
          const target = symbol && unalias(symbol);
          const file = target?.declarations?.[0]?.getSourceFile().fileName.replaceAll("\\", "/");
          if (target && file && (workspaceSource(file) || file.includes("/zod/"))) return ts.factory.createComputedPropertyName(ts.factory.createIdentifier(enqueue(target)));
        }
        if (ts.isImportTypeNode(current) && current.qualifier && ts.isLiteralTypeNode(current.argument) && ts.isStringLiteral(current.argument.literal)) {
          const module = current.argument.literal.text;
          const target = lookup(module, current.qualifier.getText());
          const local = ts.factory.createIdentifier(enqueue(target));
          const args = ts.visitNodes(current.typeArguments, visit) as ts.NodeArray<ts.TypeNode> | undefined;
          return current.isTypeOf ? ts.factory.createTypeQueryNode(local, args) : ts.factory.createTypeReferenceNode(local, args);
        }
        return ts.visitEachChild(current, visit, context);
      };
      return ts.visitNode(rootNode, visit) as typeof rootNode;
    }]);
    try { return printer.printNode(ts.EmitHint.Unspecified, result.transformed[0]!, node.getSourceFile()); }
    finally { result.dispose(); }
  };
  const constructorSignature = (signature: ts.Signature, declaration: ts.ClassDeclaration, name: string): string => {
    const params = declaration.typeParameters;
    const generic = params?.length ? "<" + params.map(param => sourceType(param)).join(", ") + ">" : "";
    const args = params?.length ? "<" + params.map(param => param.name.text).join(", ") + ">" : "";
    const parameters = signature.parameters.map(parameter => {
      const at = parameter.valueDeclaration;
      if (!at) throw new Error("missing constructor parameter " + parameter.name);
      const optional = parameter.flags & ts.SymbolFlags.Optional || ts.isParameter(at) && (at.initializer || at.questionToken);
      return parameter.name + (optional ? "?" : "") + ": " + render(checker.getTypeOfSymbolAtLocation(parameter, at));
    }).join(", ");
    return "new " + generic + "(" + parameters + "): " + name + args + ";";
  };
  const typeExport = (file: string, name: string): void => {
    const symbol = lookup(file, name);
    const declaration = symbol.declarations?.find(one => ts.isTypeAliasDeclaration(one) || ts.isInterfaceDeclaration(one) || ts.isClassDeclaration(one));
    const params = declaration && "typeParameters" in declaration ? declaration.typeParameters as ts.NodeArray<ts.TypeParameterDeclaration> | undefined : undefined;
    const generic = params?.length ? "<" + params.map(param => sourceType(param)).join(", ") + ">" : "";
    const args = params?.length ? "<" + params.map(param => param.name.text).join(", ") + ">" : "";
    exports.push("export type " + name + generic + " = Wave5SdkTypes." + enqueue(symbol) + args + ";");
  };
  const source = program.getSourceFile(resolve(root, files.authoring))!;
  const module = checker.getSymbolAtLocation(source)!;
  for (const symbol of checker.getExportsOfModule(module).sort((a, b) => a.name.localeCompare(b.name))) typeExport(files.authoring, symbol.name);
  while (pending.length) {
    const symbol = pending.shift()!;
    const name = names.get(symbol)!;
    const declaration = symbol.declarations?.find(one => ts.isTypeAliasDeclaration(one) || ts.isInterfaceDeclaration(one) || ts.isClassDeclaration(one)) ?? symbol.declarations?.[0];
    if (!declaration) throw new Error("missing Wave 5 declaration: " + symbol.name);
    if (ts.isTypeAliasDeclaration(declaration)) {
      // Generic aliases retain their original conditional/mapped types. Inferred
      // schema aliases are materialized by the checker, as in provider contracts.
      const schemaInference = ts.isTypeReferenceNode(declaration.type) && ["infer", "input", "output"].includes(declaration.type.typeName.getText().split(".").at(-1)!);
      const body = schemaInference && !declaration.typeParameters?.length
        ? render(checker.getDeclaredTypeOfSymbol(symbol)) : sourceType(declaration.type);
      const generic = declaration.typeParameters?.length ? "<" + declaration.typeParameters.map(param => sourceType(param)).join(", ") + ">" : "";
      declarations.push("type " + name + generic + " = " + body + ";");
    } else if (ts.isInterfaceDeclaration(declaration)) {
      if (symbol.name === "IDataUnitOfWork") {
        declarations.push("interface " + name + " { " + members(checker.getDeclaredTypeOfSymbol(symbol)) + " }");
      } else {
        const renamed = ts.factory.updateInterfaceDeclaration(declaration, undefined, ts.factory.createIdentifier(name), declaration.typeParameters, declaration.heritageClauses, declaration.members);
        declarations.push(sourceType(renamed));
      }
    } else if (ts.isClassDeclaration(declaration)) {
      const type = checker.getDeclaredTypeOfSymbol(symbol);
      const generic = declaration.typeParameters?.length ? "<" + declaration.typeParameters.map(param => sourceType(param)).join(", ") + ">" : "";
      declarations.push("interface " + name + generic + " { " + members(type) + " }");
    } else if (ts.isFunctionDeclaration(declaration) && declaration.type) {
      const renamed = ts.factory.updateFunctionDeclaration(declaration, undefined, declaration.asteriskToken, ts.factory.createIdentifier(name), declaration.typeParameters, declaration.parameters, declaration.type, undefined);
      declarations.push(sourceType(renamed));
    } else if (symbol.flags & ts.SymbolFlags.Value) {
      const type = checker.getTypeOfSymbolAtLocation(symbol, symbol.valueDeclaration ?? declaration);
      declarations.push("const " + name + ": " + (ts.isVariableDeclaration(declaration) && declaration.type ? sourceType(declaration.type) : render(type)) + ";");
    } else throw new Error("unsupported Wave 5 declaration: " + symbol.name);
    if (symbol.flags & ts.SymbolFlags.Value && (ts.isTypeAliasDeclaration(declaration) || ts.isInterfaceDeclaration(declaration) || ts.isClassDeclaration(declaration))) {
      const value = symbol.valueDeclaration ?? symbol.declarations?.find(one => ts.isVariableDeclaration(one) || ts.isFunctionDeclaration(one));
      if (value) {
        if (ts.isFunctionDeclaration(value)) {
          const renamed = ts.factory.updateFunctionDeclaration(value, undefined, value.asteriskToken, ts.factory.createIdentifier(name), value.typeParameters, value.parameters, value.type, undefined);
          declarations.push(sourceType(renamed));
        } else {
          const type = checker.getTypeOfSymbolAtLocation(symbol, value);
          const constructors = type.getConstructSignatures();
          const valueType = ts.isVariableDeclaration(value) && value.type ? sourceType(value.type)
            : constructors.length && ts.isClassDeclaration(declaration) ? "{ " + constructors.map(signature => constructorSignature(signature, declaration, name)).join(" ") + " }"
            : render(type);
          declarations.push("const " + name + ": " + valueType + ";");
        }
      }
    }
  }
  const text = `import type * as Zod from "zod";
import type * as ZodCore from "zod/v4/core";
declare namespace Wave5SdkTypes {\n${declarations.join("\n")}\n}\n${exports.map(qualify).join("\n")}\n`;
  if (/import\(|@agent-harness\/|[A-Z]:[\/]/.test(text)) throw new Error("private Wave 5 SDK declaration escaped localization");
  if (givenProgram === undefined) cached = text;
  return text;
}

function qualify(line: string): string { return line.replace(/(?<![A-Za-z0-9_.])T[0-9]+(?![A-Za-z0-9_])/g, name => "Wave5SdkTypes." + name); }
