/**
 * A graph in words and in a diagram, written from its own definition, so neither can drift from it.
 *
 * `graph.describe()` is the reading order: each node and its ways out in the order they are asked, with each one's label
 * and condition. `graph.toMermaid()` is the same graph as a flowchart. What a definition leaves implicit is written out
 * here: the kit's cancel route that comes first for every node, the budget check before a model call, and the turn
 * `canceled` and `failed` outcomes end by themselves.
 *
 * The default graphs' own copies are in `default/graphs/index.ts` (the port of `graphs.md`), and a test fails when one
 * stops matching what its graph says.
 */

import { repr } from "@agent-harness/core/Base";
import { assertNever } from "@agent-harness/core";
import { AiEdgeKind } from "./Graph";
import type { AiEdge, AiGraph } from "./Graph";
import { AiNode } from "./Node";
import { AiBack, AiEnd } from "./Route";

function target(edge: AiEdge): string {
  const goal = edge.route.target;
  if (goal instanceof AiEnd) {
    return `end ${goal.outcome}`;
  }
  return goal instanceof AiBack ? "back to the node that asked" : goal.name;
}

/** The nodes in reading order: the entry first, then each as it is first reached. */
function order(graph: AiGraph): string[] {
  const seen = new Set<string>([graph.entry.name]);
  const queue: string[] = [graph.entry.name];
  const reading: string[] = [graph.entry.name];
  while (queue.length > 0) {
    const name = queue.shift() as string;
    for (const edge of graph.edgesFrom(name)) {
      const goal = edge.route.target;
      if (goal instanceof AiNode && !seen.has(goal.name)) {
        seen.add(goal.name);
        queue.push(goal.name);
        reading.push(goal.name);
      }
    }
  }
  const rest = [...graph.nodes.keys()].filter((name) => !seen.has(name)).sort();
  return [...reading, ...rest];
}

/** A node's own edges, in the order they are asked: not the any-node routes in front of them. */
function own(graph: AiGraph, name: string): AiEdge[] {
  return graph.edgesFrom(name).slice(graph.anyEdges.length);
}

export function describe(graph: AiGraph): string {
  const [kitCancel, ...others] = graph.anyEdges as readonly [AiEdge, ...AiEdge[]];
  const spends = [...graph.nodes.values()].filter((node) => node.spends).map((node) => node.name);
  const lines: string[] = [
    `graph ${graph.id}`,
    `entry: ${graph.entry.name} · closer: ${graph.closer.name} (it runs before every end)`,
    "",
    "for every node, first:",
    `  ${kitCancel.id}: a cancel was asked for and nothing is in flight → ${target(kitCancel)}`,
  ];
  for (const edge of others) {
    const when = edge.route.when;
    lines.push(`  ${edge.id}: ${when !== null ? when.describe() : "always"} → ${target(edge)}`);
  }
  lines.push("a node that returns failed or canceled → end failed or canceled, before its transitions are asked");
  if (spends.length > 0) {
    lines.push(`before a model call (${spends.join(", ")}): steps, tokens, cost or seconds spent → end exhausted`);
  }
  for (const name of order(graph)) {
    lines.push("", name);
    const edges = own(graph, name);
    const listed = edges.filter((edge) => edge.kind !== AiEdgeKind.Outcome);
    if (name === "assistant_routing") {
      lines[lines.length - 1] =
        "assistant_routing  (the engine's own: entered only under assistant routing; it chooses, records, routes)";
    }
    for (const edge of listed) {
      lines.push(line(edge, listed));
    }
    if (name === "assistant_routing") {
      lines.push("  a choice of nothing, or a failed call → wherever rules would have sent the node it was routing");
    }
  }
  return `${lines.join("\n")}\n`;
}

/** One way out, as it reads: its label, why, what an assistant is told of it, and where it leads. */
function line(edge: AiEdge, listed: readonly AiEdge[]): string {
  const when = edge.route.when;
  const guard = when !== null ? when.describe() : "";
  switch (edge.kind) {
    case AiEdgeKind.Assist:
      return `  ${edge.label}: under assistant routing, when an offer is available and the budget can afford a call → ${target(edge)}`;
    case AiEdgeKind.AssistExit:
      return `  after ${edge.source}: ${edge.label} → ${target(edge)}`;
    case AiEdgeKind.Offer:
    case AiEdgeKind.OfferRule: {
      const alsoRule = edge.kind === AiEdgeKind.OfferRule;
      const kind = alsoRule ? "a rule, and an offer" : "an offer";
      const lead = guard && alsoRule ? `${guard} · ` : "";
      const available = guard && !alsoRule ? `, available when ${guard}` : "";
      return `  ${edge.label}: ${lead}${kind}: ${repr(edge.offer)}${available} → ${target(edge)}`;
    }
    case AiEdgeKind.Rule:
    case AiEdgeKind.Default:
    case AiEdgeKind.Outcome:
      break;
    default:
      assertNever(edge, "edge kind");
  }
  let why: string;
  if (when !== null) {
    why = guard;
  } else {
    why = listed.length > 1 && edge === listed[listed.length - 1] ? "otherwise" : "";
  }
  return `  ${edge.label}${why ? `: ${why}` : ""} → ${target(edge)}`;
}

function nodeId(name: string): string {
  return name.replace(/\W+/g, "_").replace(/^_+|_+$/g, "") || "node";
}

/**
 * The graph as a flowchart. The kit's cancel route and the `canceled` and `failed` auto-ends are left out: every node has
 * them, and they would bury the flow.
 */
export function toMermaid(graph: AiGraph): string {
  const lines: string[] = ["flowchart TD"];
  const ends = new Set<string>();
  let backs = false;
  for (const name of order(graph)) {
    lines.push(`    ${nodeId(name)}["${name}"]`);
  }
  for (const name of order(graph)) {
    for (const edge of own(graph, name)) {
      if (edge.kind === AiEdgeKind.Outcome) {
        continue;
      }
      const goal = edge.route.target;
      let to: string;
      if (goal instanceof AiEnd) {
        ends.add(goal.outcome);
        to = `end_${goal.outcome}`;
      } else if (goal instanceof AiBack) {
        to = "back";
        backs = true;
      } else {
        to = nodeId(goal.name);
      }
      let label = edge.label.replaceAll('"', "'");
      if (edge.kind === AiEdgeKind.AssistExit) {
        label = `${edge.source}: ${label}`;
      }
      const dotted = edge.kind === AiEdgeKind.Offer || edge.kind === AiEdgeKind.OfferRule || edge.kind === AiEdgeKind.Assist || edge.kind === AiEdgeKind.AssistExit;
      const arrow = dotted ? "-.->" : "-->";
      lines.push(`    ${nodeId(name)} ${arrow}|"${label}"| ${to}`);
    }
  }
  for (const outcome of [...ends].sort()) {
    lines.push(`    end_${outcome}(["end: ${outcome}"])`);
  }
  if (backs) {
    lines.push('    back(["back to the node that asked"])');
  }
  return `${lines.join("\n")}\n`;
}
