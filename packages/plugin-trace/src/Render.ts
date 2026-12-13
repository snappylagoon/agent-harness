import { TraceKind } from "./Builder";
import type { ISessionTrace, ITraceNode, ITraceProvenance } from "./Builder";

function served(provenance: readonly ITraceProvenance[]): string {
  if (provenance.length === 0) {
    return "";
  }
  const parts = provenance.map((one) => {
    if (one.plugin === null) {
      return one.kind === "own" ? `${one.kind} ${one.id}: the session's own` : `${one.kind} ${one.id}: no plugin`;
    }
    const bundle = one.bundle === undefined ? "" : ` bundle ${one.bundle.slice(0, 8)}`;
    const version = one.version === undefined ? "" : ` version ${one.version}`;
    return `${one.kind} ${one.id}: plugin "${one.plugin}"${bundle}${version}`;
  });
  return `  [${parts.join("; ")}]`;
}

function timing(node: ITraceNode): string {
  return node.durationMs === undefined ? "" : ` (${node.durationMs} ms)`;
}

function describe(node: ITraceNode): string {
  const usage = node.kind === TraceKind.ModelResponse ? (node.data["usage"] as { inputTokens: number; outputTokens: number }) : null;
  const tokens = usage === null ? "" : ` [${usage.inputTokens} in / ${usage.outputTokens} out]`;
  return `${node.title}${tokens}${timing(node)}${served(node.provenance)}`;
}

/**
 * A readable rendering of a trace: one line per step, indented under the step it hangs from, with the plugin that served it
 * (row, bundle hash, version), the tokens and the time. Everything in it is in the structured trace; nothing is added.
 */
export function renderSessionTrace(trace: ISessionTrace): string {
  const children = new Map<string | null, ITraceNode[]>();
  for (const node of trace.nodes) {
    const list = children.get(node.parentId) ?? [];
    list.push(node);
    children.set(node.parentId, list);
  }
  const lines: string[] = [];
  const draw = (node: ITraceNode, depth: number): void => {
    lines.push(`${"  ".repeat(depth)}${describe(node)}`);
    for (const next of children.get(node.id) ?? []) {
      draw(next, depth + 1);
    }
  };
  for (const root of children.get(null) ?? []) {
    draw(root, 0);
  }
  if (trace.problems.length > 0) {
    lines.push("", "PROBLEMS:", ...trace.problems.map((problem) => `  ${problem}`));
  }
  return lines.join("\n");
}
