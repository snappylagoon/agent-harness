import { join, relative, resolve } from "node:path";
import { HARNESS_NAME } from "@agent-harness/core/Identity";
import ts from "typescript-ast";

import { isWithinDirectory, resolveSdkRoot, resolvedSdkRoots } from "./PluginSdkPaths";

const ROOT = resolve(import.meta.dir, "..");

// Follows Wave5Declarations: derive library/MCP/script contracts from engine types.
// Zod inference is
// expanded by the checker; private modules become local declaration-only types.
// This neither executes providers nor copies their implementation into the SDK.
let cached: { readonly root: string; readonly text: string } | undefined;
export function wave6Declarations(givenProgram?: ts.Program, root: string = ROOT): string {
  root = resolve(root);
  if (givenProgram === undefined && cached?.root === root) return cached.text;
  const sdkRoot = resolveSdkRoot("plugin", root);
  const sdkFile = (file: string): string => relative(root, join(sdkRoot, file)).replaceAll("\\", "/");
  const files = {
    authoring: sdkFile("src/Wave6.ts"),
    consumers: sdkFile("src/Wave7.ts"),
    bridges: sdkFile("src/Wave8.ts"),
    finalPlugins: sdkFile("src/Wave9.ts"),
    storage: "packages/storage/src/Storage.ts",
  };
  const sdkRoots = resolvedSdkRoots(root, ["plugin", "ui"]);
  const workspaceSource = (file: string): boolean => {
    const normalized = file.replaceAll("\\", "/");
    if (normalized.includes("/packages/") || normalized.startsWith("packages/")) return true;
    const absolute = resolve(root, file);
    return sdkRoots.some((dir) => isWithinDirectory(absolute, dir));
  };
  const program = givenProgram ?? ts.createProgram(Object.values(files).map(file => resolve(root, file)), {
    target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.Preserve,
    moduleResolution: ts.ModuleResolutionKind.Bundler, strict: true,
    skipLibCheck: true, customConditions: ["repo"], types: ["bun"],
  });
  const authoring = program.getSourceFile(resolve(root, files.authoring));
  if (!authoring) throw new Error("missing Wave 6 authoring source");
  const errors = [...program.getSyntacticDiagnostics(authoring), ...program.getSemanticDiagnostics(authoring)];
  if (errors.length) throw new Error("invalid Wave 6 source contracts: " + errors.map(error => ts.flattenDiagnosticMessageText(error.messageText, " ")).join("; "));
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
  for (const [specifier, prefix] of [["zod", "Zod"], ["zod/v4/core", "ZodCore"], ["react", "React"]] as const) {
    const path = ts.resolveModuleName(specifier, resolve(root, files.authoring), program.getCompilerOptions(), ts.sys).resolvedModule?.resolvedFileName;
    const source = path && program.getSourceFile(path);
    const module = source && checker.getSymbolAtLocation(source);
    if (!module) throw new Error("missing SDK type peer " + specifier);
    collectPeer(module, prefix);
  }
  const lookup = (file: string, name: string): ts.Symbol => {
    const resolved = ts.resolveModuleName(file, resolve(root, files.authoring), program.getCompilerOptions(), ts.sys).resolvedModule?.resolvedFileName;
    const source = [file, resolve(root, file), file + ".ts", resolve(root, file + ".ts"), file + ".d.ts", file + ".d.cts", ...(resolved ? [resolved] : [])].map(path => program.getSourceFile(path)).find(Boolean);
    if (!source) throw new Error("Wave 6 SDK declaration source missing: " + file);
    const parts = name.split(".");
    const module = checker.getSymbolAtLocation(source);
    let symbol = module && checker.getExportsOfModule(module).find(one => one.name === parts[0])
      || checker.getSymbolsInScope(source, ts.SymbolFlags.Type | ts.SymbolFlags.Value | ts.SymbolFlags.Alias).find(one => one.name === parts[0]);
    for (const part of parts.slice(1)) symbol = symbol && checker.getExportsOfModule(unalias(symbol)).find(one => one.name === part);
    if (!symbol) throw new Error("Wave 6 SDK declaration missing: " + file + "#" + name);
    return unalias(symbol);
  };

  const enqueue = (symbol: ts.Symbol): string => {
    symbol = unalias(symbol);
    // MCP transports expose the public client contract. Keep that third-party
    // type at its public declaration entry rather than copying its internals.
    if (symbol.name === "Client" && symbol.declarations?.some(declaration => declaration.getSourceFile().fileName.replaceAll(String.fromCharCode(92), "/").includes("/@modelcontextprotocol/sdk/"))) return "McpClient";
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
    if (!workspaceSource(file) && !file.replaceAll("\\", "/").includes("/zod/")) throw new Error(`external Wave 6 SDK declaration: ${whole}`);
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
  const members = (type: ts.Type, selected?: readonly string[]): string => checker.getPropertiesOfType(type).filter(property => publicProperty(property) && (selected === undefined || selected.includes(property.name))).map(property => {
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
      if (!alias || !ts.isTypeAliasDeclaration(alias) || !ts.isFunctionTypeNode(alias.type)) {
        const signatures = checker.getNonNullableType(type).getCallSignatures();
        if (!signatures.length) throw new Error("missing Wave 6 SDK method signature: " + property.name);
        return signatures.map(signature => name + optional + localize(checker.signatureToString(signature, undefined, flags)) + ";").join(" ");
      }
      const arrow = alias.type.getChildren(source).find(child => child.kind === ts.SyntaxKind.EqualsGreaterThanToken);
      if (!arrow) throw new Error("missing Wave 6 method arrow");
      return name + optional + signature.slice(0, arrow.getStart(source) - prefix.length) + ": " + signature.slice(arrow.end - prefix.length) + ";";
    }
    return (readonly ? "readonly " : "") + name + optional + ": " + render(type) + ";";
  }).join("\n");
  const printer = ts.createPrinter({ removeComments: true });
  const sourceType = (node: ts.Node): string => {
    const result = ts.transform(node, [context => rootNode => {
      const visit: ts.Visitor = current => {
        if (ts.isParameter(current) && current.initializer) {
          return ts.factory.updateParameterDeclaration(current, undefined, current.dotDotDotToken, ts.isIdentifier(current.name) ? current.name : ts.factory.createIdentifier("arg" + current.pos), current.questionToken ?? ts.factory.createToken(ts.SyntaxKind.QuestionToken), current.type ? ts.visitNode(current.type, visit) as ts.TypeNode : (ts.createSourceFile("parameter.ts", "type Parameter = " + render(checker.getTypeAtLocation(current)), ts.ScriptTarget.Latest, true).statements[0] as ts.TypeAliasDeclaration).type, undefined);
        }
        if (ts.isTypeReferenceNode(current) || ts.isTypeQueryNode(current)) {
          const entity = ts.isTypeReferenceNode(current) ? current.typeName : current.exprName;
          const symbol = checker.getSymbolAtLocation(entity);
          const target = symbol && unalias(symbol);
          const file = target?.declarations?.[0]?.getSourceFile().fileName.replaceAll("\\", "/");
          if (target && file && (workspaceSource(file) || file.includes("/zod/") || file.includes("/@modelcontextprotocol/sdk/") || file.includes("/@types/react/"))) {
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
          if (target && file && (workspaceSource(file) || file.includes("/zod/") || file.includes("/@modelcontextprotocol/sdk/"))) {
            return ts.factory.updateExpressionWithTypeArguments(current, ts.factory.createIdentifier(enqueue(target)), ts.visitNodes(current.typeArguments, visit) as ts.NodeArray<ts.TypeNode> | undefined);
          }
        }
        if (ts.isComputedPropertyName(current) && ts.isIdentifier(current.expression)) {
          const symbol = checker.getSymbolAtLocation(current.expression);
          const target = symbol && unalias(symbol);
          const file = target?.declarations?.[0]?.getSourceFile().fileName.replaceAll("\\", "/");
          if (target && file && (workspaceSource(file) || file.includes("/zod/") || file.includes("/@modelcontextprotocol/sdk/"))) return ts.factory.createComputedPropertyName(ts.factory.createIdentifier(enqueue(target)));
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
      const rest = ts.isParameter(at) && at.dotDotDotToken ? "..." : "";
      return rest + parameter.name + (optional && !rest ? "?" : "") + ": " + render(checker.getTypeOfSymbolAtLocation(parameter, at));
    }).join(", ");
    return "new " + generic + "(" + parameters + "): " + name + args + ";";
  };
  const typeExport = (file: string, name: string): void => {
    const symbol = lookup(file, name);
    if (!(symbol.flags & ts.SymbolFlags.Type)) throw new Error("Wave 6 type export names a value-only symbol: " + name);
    const declaration = symbol.declarations?.find(one => ts.isTypeAliasDeclaration(one) || ts.isInterfaceDeclaration(one) || ts.isClassDeclaration(one));
    const params = declaration && "typeParameters" in declaration ? declaration.typeParameters as ts.NodeArray<ts.TypeParameterDeclaration> | undefined : undefined;
    const generic = params?.length ? "<" + params.map(param => sourceType(param)).join(", ") + ">" : "";
    const args = params?.length ? "<" + params.map(param => param.name.text).join(", ") + ">" : "";
    exports.push("export type " + name + generic + " = Wave6SdkTypes." + enqueue(symbol) + args + ";");
  };
  const source = program.getSourceFile(resolve(root, files.authoring))!;
  const module = checker.getSymbolAtLocation(source)!;
  // Wave 5 owns AiToolErrorKind; reuse prior public type names when adding values.
  const exportedTypes = new Set(["AiToolErrorKind", "AiReasoningEffort"]);
  for (const symbol of checker.getExportsOfModule(module).sort((a, b) => a.name.localeCompare(b.name))) {
    typeExport(files.authoring, symbol.name);
    exportedTypes.add(symbol.name);
  }
  // Derive the public storage options and their dependencies from the owning
  // source contract, using the same isolation/localization graph as the waves.
  typeExport(files.storage, "StorageOptions");
  // Harness authors receive the exact execution graph, context and services.
  // Localize owner contracts rather than maintaining parallel handwritten shapes.
  for (const [file, names] of [
    ["packages/agent/src/harness/Port.ts", ["AiHarnessCapabilities", "IAiHarness"]],
    ["packages/agent/src/records/Context.ts", ["AiAgentContext"]],
    ["packages/agent/src/harness/Services.ts", ["IAiHarnessServices"]],
    ["packages/agent/src/harness/Signals.ts", ["AiHarnessSignal", "AiHarnessEnd"]],
    ["packages/core/src/generation/Result.ts", ["AiRuntimeUpdate"]],
  ] as const) for (const name of names) { typeExport(file, name); exportedTypes.add(name); }
  exports.push("export declare const AiRuntimeUpdateSchema: typeof Wave6SdkTypes." + enqueue(lookup("packages/core/src/generation/Result.ts", "AiRuntimeUpdateSchema")) + ";");
  // Match the kernel's Cordis service augmentation with its generated entry
  // contract, sharing the SDK registry shape without a runtime dependency.
  const turnToolsEntry = enqueue(lookup("packages/core/kernel/src/Services.ts", "ITurnToolsEntry"));
  exports.push('declare module "@deepseek-ai/cordis" { interface Context { turnTools: Registry<' + turnToolsEntry + '>; } }');
  const versions = enqueue(lookup("packages/core/kernel/src/Services.ts", "IVersionsService"));
  exports.push('declare module "@deepseek-ai/cordis" { interface Context { versions: ' + versions + '; } }');
  const uiEntry = enqueue(lookup("packages/core/kernel/src/Services.ts", "IUiEntry"));
  exports.push('declare module "@deepseek-ai/cordis" { interface Context { ui: Registry<' + uiEntry + '> & { setRefusals(ctx: Context, list: readonly { readonly path: string; readonly message: string }[]): void }; } }');
  const projects = enqueue(lookup("packages/sessions/src/repositories/Projects.ts", "ISessionProjectRepository"));
  exports.push("export interface ISessionUnitOfWork { readonly sessionProjects: " + projects + "; }");
  // Consumer helpers and bridge contracts share the localization graph so
  // schema/service identities survive without private imports in the release.
  for (const consumerFile of [files.consumers, files.bridges, files.finalPlugins]) {
    const consumers = program.getSourceFile(resolve(root, consumerFile));
    if (!consumers) throw new Error("missing consumer authoring source: " + consumerFile);
    const consumerErrors = [...program.getSyntacticDiagnostics(consumers), ...program.getSemanticDiagnostics(consumers)];
    if (consumerErrors.length) throw new Error("invalid consumer contracts: " + consumerErrors.map(error => ts.flattenDiagnosticMessageText(error.messageText, " ")).join("; "));
    for (const exported of checker.getExportsOfModule(checker.getSymbolAtLocation(consumers)!).sort((a, b) => a.name.localeCompare(b.name))) {
      const symbol = unalias(exported);
      if (symbol.flags & ts.SymbolFlags.Type && !exportedTypes.has(exported.name)) {
        typeExport(consumerFile, exported.name);
        exportedTypes.add(exported.name);
      }
      if (consumerFile !== files.finalPlugins && symbol.flags & ts.SymbolFlags.Value) exports.push("export declare const " + exported.name + ": typeof Wave6SdkTypes." + enqueue(symbol) + ";");
    }
  }
  for (const [service, contract] of [
    ["browserAutomation", "IBrowserAutomationPort"], ["computerAutomation", "IComputerAutomationPort"],
    ["dictationPort", "IDictationPort"], ["dictation", "IDictationService"], ["computerUse", "IComputerUseService"],
  ]) exports.push('declare module "@deepseek-ai/cordis" { interface Context { ' + service + ': ' + enqueue(lookup("packages/core/kernel/src/Services.ts", contract!)) + '; } }');
  while (pending.length) {
    const symbol = pending.shift()!;
    const name = names.get(symbol)!;
    const declaration = symbol.declarations?.find(one => ts.isTypeAliasDeclaration(one) || ts.isInterfaceDeclaration(one) || ts.isClassDeclaration(one)) ?? symbol.declarations?.[0];
    if (!declaration) throw new Error("missing Wave 6 declaration: " + symbol.name);
    if (ts.isTypeAliasDeclaration(declaration)) {
      // Generic aliases retain their original conditional/mapped types. Inferred
      // schema aliases are materialized by the checker, as in provider contracts.
      const schemaInference = ts.isTypeReferenceNode(declaration.type) && ["infer", "input", "output"].includes(declaration.type.typeName.getText().split(".").at(-1)!);
      const body = schemaInference && !declaration.typeParameters?.length
        ? render(checker.getDeclaredTypeOfSymbol(symbol)) : sourceType(declaration.type);
      const generic = declaration.typeParameters?.length ? "<" + declaration.typeParameters.map(param => sourceType(param)).join(", ") + ">" : "";
      declarations.push("type " + name + generic + " = " + body + ";");
    } else if (ts.isInterfaceDeclaration(declaration)) {
      const renamed = ts.factory.updateInterfaceDeclaration(declaration, undefined, ts.factory.createIdentifier(name), declaration.typeParameters, declaration.heritageClauses, declaration.members);
      declarations.push(sourceType(renamed));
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
    } else throw new Error("unsupported Wave 6 declaration: " + symbol.name);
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
            : constructors.length && ts.isClassDeclaration(declaration) ? "{ " + constructors.map(signature => constructorSignature(signature, declaration, name)).join(" ") + " " + members(type) + " }"
            : render(type);
          declarations.push("const " + name + ": " + valueType + ";");
        }
      }
    }
  }
  const text = `import type { Client as McpClient } from "@modelcontextprotocol/sdk/client/index.js";
import type * as React from "react";
declare namespace Wave6SdkTypes {\n${declarations.join("\n")}\n}\n${exports.map(qualify).join("\n")}\n`;
  if (new RegExp(`import\\(|@${HARNESS_NAME}/|[A-Z]:[/]`).test(text)) throw new Error("private Wave 6 SDK declaration escaped localization");
  if (givenProgram === undefined) cached = { root, text };
  return text;
}

function qualify(line: string): string { return line.replace(/(?<![A-Za-z0-9_.])T[0-9]+(?![A-Za-z0-9_])/g, name => "Wave6SdkTypes." + name); }
