import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript-ast";

import { ROOT } from "./SourceScan";

// The state machine scan (docs/specs/investigations/STATE_MACHINE_REVIEW.md, "Guards worth adding"): one pass of the TypeScript
// compiler's parser over the production sources (`.ts` and `.tsx` under `packages/*/src` and `apps/*/src`) that finds the shapes
// which usually hide a hand-made state machine. `tests/guards/StateMachineGuards.test.ts` ratchets each rule (today's hits are
// recorded in `ratchet-exceptions.json`, the list may only shrink) and `bun scripts/StateMachineReport.ts` prints the counts.
//
// How to fix a hit: model the states as one `as const` enum plus a discriminated union, one step function (state, event) to
// state, and an exhaustive `switch` that ends in `assertNever` (`@agent-harness/core`, or `@agent-harness/client-sdk` in the
// app). Booleans that can contradict each other (started and stopped, loading and failed) become one value of that enum.
// (`typescript-ast` is TypeScript 5 under an alias: the TypeScript 7 package has no JavaScript parser API.)

export const RULES = ["lifecycleFlags", "statusNullable", "loadingFailed", "unclosedSwitch", "nullableUseState"] as const;
export type Rule = (typeof RULES)[number];

export type Hit = { readonly rule: Rule; readonly line: number; readonly what: string };

const LIFECYCLE = new Set([
  "started", "starting", "stopped", "stopping", "closed", "closing", "disposed", "disposing", "open", "opened", "ready", "failed",
  "done", "finished", "connected", "connecting", "watching", "running", "loading", "pending", "cancelled", "canceled", "over",
  "aborted", "ended", "completed", "destroyed", "booted", "settled",
]);

const FAILED = new Set(["failed", "errored", "failure", "error", "iserror", "haserror"]);

/** `isOpen` and `open` are one lifecycle word. */
const lifecycleWord = (name: string): string => name.replace(/^(is|has|was|did)(?=[A-Z])/, "").toLowerCase();

const SUBJECT = /(?:\.|\?\.)(?:kind|ctl|reason|status|state|phase|outcome|type)$/;
const STATUS_MEMBERS = new Set(["status", "state", "outcome", "phase"]);

type Member = { readonly name: string; readonly isBoolean: boolean; readonly nullable: boolean };

const defined = <T>(value: T | undefined): value is T => value !== undefined;

const nameOf = (name: ts.PropertyName | undefined): string | undefined =>
  name !== undefined && (ts.isIdentifier(name) || ts.isStringLiteral(name)) ? name.text : undefined;

const isNullish = (node: ts.TypeNode): boolean =>
  node.kind === ts.SyntaxKind.UndefinedKeyword ||
  node.kind === ts.SyntaxKind.NullKeyword ||
  (ts.isLiteralTypeNode(node) && node.literal.kind === ts.SyntaxKind.NullKeyword) ||
  (ts.isUnionTypeNode(node) && node.types.some(isNullish)) ||
  (ts.isParenthesizedTypeNode(node) && isNullish(node.type));

const isOnlyNull = (node: ts.TypeNode): boolean => ts.isLiteralTypeNode(node) && node.literal.kind === ts.SyntaxKind.NullKeyword;

const isBooleanType = (node: ts.TypeNode): boolean =>
  node.kind === ts.SyntaxKind.BooleanKeyword ||
  (ts.isLiteralTypeNode(node) && (node.literal.kind === ts.SyntaxKind.TrueKeyword || node.literal.kind === ts.SyntaxKind.FalseKeyword)) ||
  (ts.isUnionTypeNode(node) && node.types.some(isBooleanType) && node.types.every((part) => isBooleanType(part) || isNullish(part)));

const isBooleanLiteral = (node: ts.Expression | undefined): boolean =>
  node !== undefined && (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword);

function memberOfSignature(member: ts.TypeElement | ts.ClassElement): Member | undefined {
  if (!ts.isPropertySignature(member) && !ts.isPropertyDeclaration(member)) {
    return undefined;
  }
  const name = nameOf(member.name);
  if (name === undefined) {
    return undefined;
  }
  const type = member.type;
  const initializer = ts.isPropertyDeclaration(member) ? member.initializer : undefined;
  return {
    name,
    isBoolean: type !== undefined ? isBooleanType(type) : isBooleanLiteral(initializer),
    // an optional `?` member is not counted: records and option bags are full of them; an explicit `| null` is a state in disguise.
    // A member that is only `null` is the other way round: the absent field of one member of a discriminated union, not a state.
    nullable: type !== undefined && isNullish(type) && !isOnlyNull(type),
  };
}

function memberOfZod(property: ts.ObjectLiteralElementLike): Member | undefined {
  if (!ts.isPropertyAssignment(property)) {
    return undefined;
  }
  const name = nameOf(property.name);
  if (name === undefined) {
    return undefined;
  }
  const text = property.initializer.getText();
  return { name, isBoolean: /\bboolean\(/.test(text), nullable: /\.(?:nullable|nullish)\(/.test(text) };
}

const ZOD_OBJECT = /(?:^|\.)(?:object|strictObject|looseObject)$/;

const typeLabel = (node: ts.Node): string => (ts.isTypeAliasDeclaration(node.parent) ? node.parent.name.text : "type literal");

type Container = { readonly members: readonly Member[]; readonly isType: boolean; readonly label: string };

/** The members of a type literal, an interface, a class or a zod object, and whether it is a type (not a class or zod object). */
function containerOf(node: ts.Node): Container | undefined {
  if (ts.isTypeLiteralNode(node) || ts.isInterfaceDeclaration(node)) {
    const label = ts.isInterfaceDeclaration(node) ? node.name.text : typeLabel(node);
    return { members: node.members.map(memberOfSignature).filter(defined), isType: true, label };
  }
  if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
    return { members: node.members.map(memberOfSignature).filter(defined), isType: false, label: node.name?.text ?? "class" };
  }
  if (ts.isCallExpression(node) && ZOD_OBJECT.test(node.expression.getText())) {
    const shape = node.arguments[0];
    if (shape !== undefined && ts.isObjectLiteralExpression(shape)) {
      return { members: shape.properties.map(memberOfZod).filter(defined), isType: false, label: "zod object" };
    }
  }
  return undefined;
}

const isFunctionLike = (node: ts.Node): node is ts.FunctionLikeDeclaration =>
  ts.isFunctionDeclaration(node) ||
  ts.isFunctionExpression(node) ||
  ts.isArrowFunction(node) ||
  ts.isMethodDeclaration(node) ||
  ts.isConstructorDeclaration(node) ||
  ts.isGetAccessor(node) ||
  ts.isSetAccessor(node);

const isLoop = (node: ts.Node): boolean =>
  ts.isForStatement(node) || ts.isForOfStatement(node) || ts.isForInStatement(node) || ts.isWhileStatement(node) || ts.isDoStatement(node);

/** A function that tsc cannot hold to exhaustiveness by its return type: no annotation or `void`, and no case that returns a value. */
function isVoidLike(fn: ts.FunctionLikeDeclaration | undefined, node: ts.SwitchStatement): boolean {
  const returnsValue = node.caseBlock.clauses.some((clause) => {
    let found = false;
    const look = (child: ts.Node): void => {
      if (ts.isReturnStatement(child) && child.expression !== undefined) {
        found = true;
      } else if (!isFunctionLike(child)) {
        ts.forEachChild(child, look);
      }
    };
    clause.statements.forEach(look);
    return found;
  });
  if (returnsValue) {
    return false;
  }
  const returnType = fn?.type?.getText();
  return returnType === undefined || returnType === "void" || returnType === "Promise<void>" || returnType === "Promise<undefined>";
}

function isNullableUseState(call: ts.CallExpression): boolean {
  if (!/^(?:React\.)?useState$/.test(call.expression.getText())) {
    return false;
  }
  const typeArgument = call.typeArguments?.[0];
  if (typeArgument !== undefined) {
    return isNullish(typeArgument);
  }
  return call.arguments[0]?.kind === ts.SyntaxKind.NullKeyword;
}

function hasAncestor(node: ts.Node, stop: ts.Node, test: (candidate: ts.Node) => boolean): boolean {
  for (let current = node.parent; current !== undefined && current !== stop; current = current.parent) {
    if (test(current)) {
      return true;
    }
  }
  return false;
}

/** Every hit of the five rules in one source text. `fileName` decides `.tsx` parsing only. */
export function findHits(fileName: string, text: string): Hit[] {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, fileName.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const hits: Hit[] = [];
  const add = (rule: Rule, node: ts.Node, what: string): void => {
    hits.push({ rule, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1, what });
  };
  // `let` flags and nullable `useState` calls are counted per nearest function (or the file)
  const lets = new Map<ts.Node, { node: ts.Node; names: string[] }>();
  const states = new Map<ts.Node, { node: ts.Node; count: number }>();

  const visit = (node: ts.Node, fn: ts.Node): void => {
    const container = containerOf(node);
    if (container !== undefined) {
      const lifecycle = container.members.filter((member) => member.isBoolean && LIFECYCLE.has(lifecycleWord(member.name)));
      if (lifecycle.length >= 2) {
        add("lifecycleFlags", node, `${container.label}: ${lifecycle.map((member) => member.name).join(", ")}`);
      }
      const hasStatus = container.members.some((member) => STATUS_MEMBERS.has(member.name));
      const nullable = container.members.filter((member) => member.nullable && !STATUS_MEMBERS.has(member.name));
      if (container.isType && hasStatus && nullable.length >= 2) {
        add("statusNullable", node, `${container.label}: ${nullable.map((member) => member.name).join(", ")}`);
      }
      const loading = container.members.some((member) => member.isBoolean && /^(?:is)?loading$/i.test(member.name));
      const failed = container.members.some((member) => FAILED.has(member.name.toLowerCase()));
      if (loading && failed) {
        add("loadingFailed", node, container.label);
      }
    }
    if (ts.isVariableDeclarationList(node) && (node.flags & ts.NodeFlags.Let) !== 0) {
      for (const declaration of node.declarations) {
        const isFlag =
          ts.isIdentifier(declaration.name) &&
          LIFECYCLE.has(lifecycleWord(declaration.name.text)) &&
          (declaration.type !== undefined ? isBooleanType(declaration.type) : isBooleanLiteral(declaration.initializer));
        if (isFlag) {
          const entry = lets.get(fn) ?? { node, names: [] };
          entry.names.push(declaration.name.getText());
          lets.set(fn, entry);
        }
      }
    }
    if (ts.isSwitchStatement(node) && SUBJECT.test(node.expression.getText())) {
      const fallback = node.caseBlock.clauses.find(ts.isDefaultClause);
      const never = fallback !== undefined && /\b(?:assertNever|ignoreUnknown)\(/.test(fallback.getText());
      const inLoop = hasAncestor(node, fn, isLoop);
      if (!never && (inLoop || isVoidLike(isFunctionLike(fn) ? fn : undefined, node))) {
        add("unclosedSwitch", node, node.expression.getText());
      }
    }
    if (ts.isCallExpression(node) && isNullableUseState(node)) {
      const entry = states.get(fn) ?? { node: fn, count: 0 };
      entry.count += 1;
      states.set(fn, entry);
    }
    const next = isFunctionLike(node) ? node : fn;
    ts.forEachChild(node, (child) => visit(child, next));
  };
  visit(source, source);

  for (const { node, names } of lets.values()) {
    if (names.length >= 2) {
      add("lifecycleFlags", node, `let: ${names.join(", ")}`);
    }
  }
  for (const { node, count } of states.values()) {
    if (count >= 3) {
      add("nullableUseState", node, `${count} nullable useState`);
    }
  }
  return hits;
}

export type SourceText = { readonly path: string; readonly text: string };

let cached: readonly SourceText[] | null = null;

/** The production sources, `.ts` and `.tsx`, read once per process (generated shadcn components are not ours). */
export function productionSources(): readonly SourceText[] {
  if (cached === null) {
    const glob = new Bun.Glob("{packages,apps}/*/src/**/*.{ts,tsx}");
    cached = [...glob.scanSync({ cwd: ROOT })]
      .map((path) => path.replaceAll("\\", "/"))
      .sort()
      .filter((path) => !path.includes("/src/components/ui/"))
      .map((path) => ({ path, text: readFileSync(join(ROOT, path), "utf8") }));
  }
  return cached;
}

export type Counts = Readonly<Record<Rule, Readonly<Record<string, number>>>>;

let scanned: Counts | null = null;

/** Per rule, per file: how many hits. One parse of every file, shared by the five guards and the report. */
export function scanProduction(): Counts {
  if (scanned === null) {
    const found: Record<Rule, Record<string, number>> = { lifecycleFlags: {}, statusNullable: {}, loadingFailed: {}, unclosedSwitch: {}, nullableUseState: {} };
    for (const { path, text } of productionSources()) {
      for (const hit of findHits(path, text)) {
        found[hit.rule][path] = (found[hit.rule][path] ?? 0) + 1;
      }
    }
    scanned = found;
  }
  return scanned;
}
