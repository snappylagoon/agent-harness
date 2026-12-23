import type { MethodResult } from "@agent-harness/client-sdk";

import { asDict, asString, isDict, pick, show } from "../../lib/Json";
import { FeedKind } from "../../feed/Kinds";


export type TraceNode = MethodResult<"traces.session.build">["nodes"][number];
export type TraceSession = MethodResult<"traces.session.build">["sessions"][number];

export type TreeNode<T> = { readonly node: T; readonly children: TreeNode<T>[] };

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

export function flatten<T>(forest: readonly TreeNode<T>[], depth = 0): { node: T; depth: number }[] {
  return forest.flatMap((entry) => [{ node: entry.node, depth }, ...flatten(entry.children, depth + 1)]);
}

export function nodesOfTurn(nodes: readonly TraceNode[], turnId: string): TraceNode[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const kept = new Set<string>();
  const addWithAncestors = (node: TraceNode): void => {
    let current: TraceNode | undefined = node;
    while (current !== undefined && !kept.has(current.id)) {
      kept.add(current.id);
      current = current.parentId === null ? undefined : byId.get(current.parentId);
    }
  };
  for (const node of nodes) {
    if (node.turnId === turnId) {
      addWithAncestors(node);
    }
  }
  let grown = true;
  while (grown) {
    grown = false;
    for (const node of nodes) {
      if (!kept.has(node.id) && node.parentId !== null && kept.has(node.parentId) && node.kind !== "turn") {
        kept.add(node.id);
        grown = true;
      } else if (!kept.has(node.id) && node.parentId !== null && kept.has(node.parentId) && node.kind === "turn") {
        const parent = byId.get(node.parentId);
        if (parent !== undefined && parent.turnId !== turnId && parent.kind === "session" && parent.parentId !== null) {
          kept.add(node.id);
          grown = true;
        }
      }
    }
  }
  return nodes.filter((node) => kept.has(node.id));
}

export function costOf(node: TraceNode): string | null {
  const value = pick(asDict(node.data), "costUsd", "cost_usd");
  return typeof value === "string" || typeof value === "number" ? String(value) : null;
}

export function servedBy(node: TraceNode): string {
  const entries = node.provenance.map((entry) => `${entry.plugin ?? entry.id}${entry.version === undefined || entry.version === null ? "" : `@${entry.version}`}`);
  return entries.length === 0 ? "-" : entries.join(", ");
}

export type TraceRow = { readonly seq: number | null; readonly kind: string; readonly cls: string; readonly at: string; readonly detail: string; readonly chunks: number };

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
