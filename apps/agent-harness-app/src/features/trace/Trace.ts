import type { MethodResult } from "@agent-harness/client-sdk";

import { asDict, asString, isDict, pick, show } from "../../lib/Json";
import { FeedKind } from "../../feed/Kinds";

// The pure part of the trace viewer: the nodes of `traces.session.build` as a tree, the nodes of one turn, and one line of a turn trace
// (`{ v, c, e }`, event fields as the event spells them) as a row.

export type TraceNode = MethodResult<"traces.session.build">["nodes"][number];
export type TraceSession = MethodResult<"traces.session.build">["sessions"][number];

export type TreeNode<T> = { readonly node: T; readonly children: TreeNode<T>[] };

/** The nodes as a forest by `parentId`, each level in the order the nodes happened. A node whose parent is not in the list is a root. */
export function buildTree(nodes: readonly TraceNode[]): TreeNode<TraceNode>[] {
  const byId = new Map(nodes.map((node) => [node.id, { node, children: [] as TreeNode<TraceNode>[] }]));
  const roots: TreeNode<TraceNode>[] = [];
  for (const entry of byId.values()) {
    const parent = entry.node.parentId === null ? undefined : byId.get(entry.node.parentId);
    (parent === undefined ? roots : parent.children).push(entry);
  }
  const sort = (level: TreeNode<TraceNode>[]): void => {
    level.sort((a, b) => a.node.at.localeCompare(b.node.at));
    level.forEach((entry) => sort(entry.children));
  };
  sort(roots);
  return roots;
}

/** The depth-first rows of a forest with their depth, for a flat list. */
export function flatten<T>(forest: readonly TreeNode<T>[], depth = 0): { node: T; depth: number }[] {
  return forest.flatMap((entry) => [{ node: entry.node, depth }, ...flatten(entry.children, depth + 1)]);
}

/** The nodes that belong to one turn, and the session node above it, so the tree keeps its root. */
export function nodesOfTurn(nodes: readonly TraceNode[], turnId: string): TraceNode[] {
  return nodes.filter((node) => node.turnId === turnId || (node.turnId === null && node.kind === "session" && nodes.some((other) => other.turnId === turnId && other.parentId === node.id)));
}

/** The cost a node carries in its data, if it does (turns and model responses do). */
export function costOf(node: TraceNode): string | null {
  const value = pick(asDict(node.data), "costUsd", "cost_usd");
  return typeof value === "string" || typeof value === "number" ? String(value) : null;
}

/** What served a node: `plugin@version` for each provenance entry, or `-`. */
export function servedBy(node: TraceNode): string {
  const entries = node.provenance.map((entry) => `${entry.plugin ?? entry.id}${entry.version === undefined || entry.version === null ? "" : `@${entry.version}`}`);
  return entries.length === 0 ? "-" : entries.join(", ");
}

export type TraceRow = { readonly seq: number | null; readonly kind: string; readonly cls: string; readonly at: string; readonly detail: string; readonly chunks: number };

/** One trace line as a row; a line that is not the `{ v, c, e }` shape is shown as plain text under an unknown kind. */
export function rowOfLine(line: unknown): TraceRow {
  if (!isDict(line) || !isDict(line.e)) {
    return { seq: null, kind: "unknown", cls: "", at: "", detail: show(line), chunks: 1 };
  }
  const event = line.e;
  const { kind, seq, at, turnId: _turnId, ...rest } = event;
  void _turnId;
  const delta = isDict(rest.delta) ? asString(rest.delta.text) : "";
  const detail = delta !== "" ? delta : Object.keys(rest).length === 0 ? "" : show(rest);
  return { seq: typeof seq === "number" ? seq : null, kind: asString(kind, "unknown"), cls: asString(line.c), at: asString(at), detail, chunks: 1 };
}

/** Adjacent `model.delta` rows are one streamed answer: fold them into one row so a trace of a long answer stays readable. */
export function foldDeltas(rows: readonly TraceRow[]): TraceRow[] {
  const out: TraceRow[] = [];
  for (const row of rows) {
    const last = out[out.length - 1];
    if (row.kind === FeedKind.modelDelta && last !== undefined && last.kind === FeedKind.modelDelta) {
      out[out.length - 1] = { ...last, detail: last.detail + row.detail, chunks: last.chunks + row.chunks };
    } else {
      out.push(row);
    }
  }
  return out;
}

const FAILED_STATES = new Set(["failed", "error", "errored", "denied"]);

/** The text of a failed step (its error, with the stack when it carries one), or null when the step did not fail. A failed state with no error text says the state. */
export function failureOf(node: TraceNode): string | null {
  const data = asDict(node.data);
  const error = data.error;
  if (isDict(error)) {
    const message = asString(error.message) || show(error);
    const stack = asString(error.stack);
    return stack === "" ? message : `${message}\n${stack}`;
  }
  if (typeof error === "string" && error !== "") {
    return error;
  }
  const state = asString(data.state);
  return FAILED_STATES.has(state) ? `The step ended as ${state}` : null;
}
