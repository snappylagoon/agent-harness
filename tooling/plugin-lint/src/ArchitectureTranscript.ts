import ts from "typescript-ast";
import type { Diagnostic, WorkspacePackage } from "./Architecture";

export const TRANSCRIPT_ORDER_RULE = "architecture-transcript-order";

const ORDER_FILES = /(?:^|\/)(?:feed\/(?:WorkBoundaries|AssistantContent|TurnWork|TurnView)|features\/chat\/WorkDrawer|harness\/(?:Drive|WorkStream))\.tsx?$/;
const PRESENTATION_NAMES = new Set([
  "WORK_BOUNDARY_EXTENSION", "AiWorkBoundaryExtension", "stepMessage", "defineExtension", "WorkStream", "WorkDrawer", "WorkLayout",
  "FoldedGroup", "foldedGroups", "workOf", "sectionEndOf", "expandWorkBoundaries", "withoutCapturedProgress",
]);

/** Adapters normalize events; shared code owns chronology and never selects a harness or commentary phase. */
export function architectureTranscriptSource(pkg: WorkspacePackage, source: ts.SourceFile): Diagnostic[] {
  const file = `${pkg.dir}/${source.fileName}`;
  if (!source.fileName.startsWith("src/")) return [];
  const adapter = /\/(?:plugin-)?harnesses$/.test(pkg.name);
  const ordered = ORDER_FILES.test(source.fileName);
  if (!adapter && !ordered) return [];
  const out: Diagnostic[] = [];
  const reported = new Set<string>();
  const report = (node: ts.Node, reason: string): void => {
    if (reported.has(reason)) return;
    reported.add(reason);
    out.push({ rule: TRANSCRIPT_ORDER_RULE, file, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
      specifier: reason, owner: pkg.name,
      fix: "keep transcript ordering and steering boundaries in the shared driver/feed; adapters emit normalized events and ordering must not branch by harness or text phase" });
  };
  const selector = (node: ts.Node): boolean => {
    if (ts.isIdentifier(node) && /^(?:harness|harnessId|harnessName|HarnessId|provider|providerId|adapter|adapterId|Commentary)$/i.test(node.text)) return true;
    if (ts.isStringLiteralLike(node) && node.text === "commentary") return true;
    return ts.forEachChild(node, (child) => selector(child) ? true : undefined) === true;
  };
  const visit = (node: ts.Node): void => {
    if (adapter && ts.isIdentifier(node) && PRESENTATION_NAMES.has(node.text)) {
      report(node, "adapter owns presentation ordering");
    }
    if (adapter && ts.isPropertyAssignment(node) && node.name.getText(source).replaceAll('"', "").replaceAll("'", "") === "role" && ts.isStringLiteralLike(node.initializer) && node.initializer.text === "step") {
      report(node, "adapter owns presentation ordering");
    }
    if (ordered) {
      if (ts.isCaseClause(node) && selector(node.expression)) report(node.expression, "ordering selects a harness or commentary phase");
      if (ts.isImportSpecifier(node) && (node.propertyName ?? node.name).text === "HarnessId") report(node, "ordering selects a harness or commentary phase");
      const condition = ts.isIfStatement(node) ? node.expression : ts.isConditionalExpression(node) ? node.condition : ts.isSwitchStatement(node) ? node.expression
        : ts.isBinaryExpression(node) && (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken || node.operatorToken.kind === ts.SyntaxKind.BarBarToken) ? node.left
        : ts.isElementAccessExpression(node) ? node.argumentExpression : undefined;
      if (condition !== undefined && selector(condition)) report(condition, "ordering selects a harness or commentary phase");
      if (ts.isImportDeclaration(node) && ts.isStringLiteralLike(node.moduleSpecifier) && /(?:^|\/)harnesses(?:\/|$)/.test(node.moduleSpecifier.text)) {
        report(node.moduleSpecifier, "shared ordering imports an adapter");
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}
