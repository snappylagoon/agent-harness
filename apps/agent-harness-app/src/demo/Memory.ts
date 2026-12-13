import { WireErrorCode } from "@agent-harness/client-sdk";
import { fail } from "@agent-harness/client-sdk/testing";
import type { Script } from "@agent-harness/client-sdk/testing";

import type { DemoSession, DemoTurn } from "./Backend";
import type { DemoContext } from "./Context";
import { compile } from "./Match";
import type { Query } from "./Match";
import { SearchMode, isSemanticMode } from "../lib/Wire";

// Memory in the demo world: a message that says "remember ..." leaves an extracted fact; the person can add, edit (a new fact takes the
// old one's place and the old one is kept as history), remove, and read the history of a fact. Search runs the five modes over statements.

const SYSTEM_LABELS: readonly { name: string; description: string }[] = [
  { name: "decision", description: "something that was decided, and usually why" },
  { name: "fact", description: "something that is true about the person, their work or the world" },
  { name: "preference", description: "how the person likes things done" },
  { name: "procedure", description: "how something is done, step by step" },
];

type Label = { id: string; name: string; purpose: "category" | "tag"; system: boolean; description: string; origin: "seed" | "user" | "model"; createdBy: string | null; createdAt: string | null };

type Fact = {
  id: string;
  sessionId: string;
  timelineId: string;
  sourceTurnId: string;
  kind: string;
  statement: string;
  agentRef: string;
  sessionType: string;
  ownerId: string;
  teamRef: string | null;
  supersededBy: string | null;
  createdAt: string;
  origin: "extracted" | "manual" | "edited";
  createdBy: string | null;
  clusterId: string | null;
  tags: string[];
  externalKey: string | null;
  embeddingModel: string | null;
};

export type DemoMemory = {
  readonly script: Script;
  /** What a turn that says "remember ..." leaves behind (called when the turn starts). */
  extract(session: DemoSession, turn: DemoTurn): void;
};

export function createMemory(context: DemoContext): DemoMemory {
  const facts = new Map<string, Fact>();
  // the label registry: the system labels are seeded, the rest are the person's or the model's (docs/MEMORY.md, "Labels")
  const labels = new Map<string, Label>(
    SYSTEM_LABELS.map((seed) => [seed.name, { id: context.nextId("label"), name: seed.name, purpose: "category", system: true, description: seed.description, origin: "seed", createdBy: null, createdAt: null }]),
  );
  const mode = (sessionId: string): string => context.labelsMode?.(sessionId) ?? "create";
  const adminOnly = (): void => {
    if (!context.operator) {
      throw fail("memory_admin_forbidden", "You may not administer this tenant's memory as a whole");
    }
  };
  const nameOf = (text: string): string => {
    const name = text.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9._:/-]*$/.test(name) || name.length > 64 || name.startsWith("repo:")) {
      throw fail("memory_label_invalid", `'${text}' is not a label name: lower case letters, digits and . _ : / -`);
    }
    return name;
  };
  const labelOf = (id: string): Label => {
    const found = [...labels.values()].find((label) => label.id === id);
    if (found === undefined) {
      throw fail("memory_label_not_found", `No label ${id}`);
    }
    return found;
  };
  const carrying = (name: string): Fact[] => [...facts.values()].filter((fact) => fact.kind === name || fact.tags.includes(name));
  const view = (label: Label): Record<string, unknown> => ({ ...label, usage: carrying(label.name).filter((fact) => fact.supersededBy === null).length });
  const register = (name: string, purpose: Label["purpose"], origin: Label["origin"], by: string | null): void => {
    if (!labels.has(name)) {
      labels.set(name, { id: context.nextId("label"), name, purpose, system: false, description: "", origin, createdBy: by, createdAt: context.now() });
    }
  };
  /** The kind a person's write may use (an existing category; a new one only where the session lets labels in). */
  const kindOf = (sessionId: string, kind: string): string => {
    const name = kind.trim().toLowerCase();
    const held = labels.get(name);
    if (held?.purpose === "category") {
      return name;
    }
    if (held === undefined && mode(sessionId) === "create" && /^[a-z0-9][a-z0-9._:/-]*$/.test(name)) {
      register(name, "category", "user", "demo-user");
      return name;
    }
    throw fail("memory_kind_not_allowed", `Kinds: ${[...labels.values()].filter((label) => label.purpose === "category").map((label) => label.name).join(", ")}`);
  };
  const tagsOf = (sessionId: string, tags: readonly string[]): string[] => {
    const names = tags.filter((tag) => !tag.startsWith("repo:")).map(nameOf);
    const missing = names.filter((name) => !labels.has(name));
    if (missing.length > 0 && mode(sessionId) !== "create") {
      throw fail("memory_label_invalid", `No label ${missing.join(", ")}: this session may not create labels`);
    }
    missing.forEach((name) => register(name, "tag", "user", "demo-user"));
    return [...new Set([...names, ...tags.filter((tag) => tag.startsWith("repo:"))])].sort();
  };

  const factOf = (id: string): Fact => {
    const fact = facts.get(id);
    if (fact === undefined) {
      throw fail("memory_not_found", `No fact ${id}`);
    }
    return fact;
  };

  const make = (session: DemoSession, sourceTurnId: string, origin: Fact["origin"], kind: string, statement: string, tags: string[] = []): Fact => {
    const fact: Fact = {
      id: context.nextId("fact"),
      sessionId: session.id,
      timelineId: session.activeTimelineId,
      sourceTurnId,
      kind,
      statement,
      agentRef: session.agentRef,
      sessionType: "chat",
      ownerId: "demo-user",
      teamRef: null,
      supersededBy: null,
      createdAt: context.now(),
      origin,
      createdBy: origin === "extracted" ? null : "demo-user",
      clusterId: null,
      tags,
      externalKey: null,
      embeddingModel: null,
    };
    facts.set(fact.id, fact);
    return fact;
  };

  const previousOf = (fact: Fact): Fact | undefined => [...facts.values()].find((candidate) => candidate.supersededBy === fact.id);
  /** The line of versions behind a fact, newest first. */
  const chainOf = (fact: Fact): Fact[] => {
    const chain: Fact[] = [];
    for (let at = previousOf(fact); at !== undefined; at = previousOf(at)) {
      chain.push(at);
    }
    return chain;
  };

  const script: Script = {
    "memory.facts.add": (params) => {
      const session = context.sessionOf(params.sessionId);
      const kind = kindOf(session.id, params.kind);
      const last = context.timelineTurns(session.id, params.timelineId ?? session.activeTimelineId).at(-1);
      if (last === undefined) {
        throw fail("nothing_to_remember_from", "The session has no turn yet");
      }
      return { memory: make(session, last.id, "manual", kind, params.statement) };
    },
    "memory.facts.list": (params) => {
      context.sessionOf(params.sessionId);
      const tags = params.tags ?? [];
      const items = [...facts.values()]
        .filter((fact) => fact.sessionId === params.sessionId)
        .filter((fact) => (params.includeSuperseded === true ? true : fact.supersededBy === null))
        .filter((fact) => tags.length === 0 || (params.tagsMode === "all" ? tags.every((tag) => fact.tags.includes(tag)) : tags.some((tag) => fact.tags.includes(tag))));
      return { items, nextCursor: null };
    },
    "memory.facts.get": (params) => ({ memory: factOf(params.memoryId) }),
    "memory.facts.edit": (params) => {
      const old = factOf(params.memoryId);
      if (old.supersededBy !== null) {
        throw fail("memory_superseded", "A newer fact stands in its place");
      }
      if (params.statement === undefined && params.kind === undefined && params.tags === undefined) {
        throw fail("nothing_to_edit", "Give a statement, a kind or tags");
      }
      const session = context.sessionOf(old.sessionId);
      const kind = params.kind === undefined ? old.kind : kindOf(session.id, params.kind);
      const tags = params.tags === undefined ? old.tags : tagsOf(session.id, params.tags);
      const next = make(session, old.sourceTurnId, "edited", kind, params.statement ?? old.statement, tags);
      old.supersededBy = next.id;
      return { memory: next, replaced: old.id };
    },
    "memory.facts.remove": (params) => {
      const fact = factOf(params.memoryId);
      if (fact.sessionId !== params.sessionId) {
        throw fail("memory_not_found", `No fact ${params.memoryId} in this session`);
      }
      const removed = [fact.id];
      const reinstated: string[] = [];
      const before = previousOf(fact);
      if (params.withHistory === true) {
        removed.push(...chainOf(fact).map((older) => older.id));
      } else if (before !== undefined) {
        before.supersededBy = null;
        reinstated.push(before.id);
      }
      for (const id of removed) {
        facts.delete(id);
      }
      return { removed: true, removedIds: removed, reinstatedIds: reinstated };
    },
    "memory.facts.history": (params) => {
      const fact = factOf(params.memoryId);
      return { fact, cluster: null, history: chainOf(fact) };
    },
    "memory.labels.list": () => ({ items: [...labels.values()].sort((a, b) => a.name.localeCompare(b.name)).map(view) }),
    "memory.labels.create": (params) => {
      adminOnly();
      const name = nameOf(params.name);
      if (labels.has(name)) {
        throw fail("memory_label_exists", `The label '${name}' exists`);
      }
      register(name, params.purpose ?? "tag", "user", "demo-user");
      labels.get(name)!.description = (params.description ?? "").trim();
      return { label: view(labels.get(name)!) };
    },
    "memory.labels.update": (params) => {
      adminOnly();
      const label = labelOf(params.labelId);
      const name = params.name === undefined ? label.name : nameOf(params.name);
      const purpose = params.purpose ?? label.purpose;
      if (label.system && (name !== label.name || purpose !== label.purpose)) {
        throw fail("memory_label_system", `'${label.name}' is a system label: only its description can change`);
      }
      if (name !== label.name && labels.has(name)) {
        throw fail("memory_label_exists", `The label '${name}' exists`);
      }
      const held = carrying(label.name);
      if (purpose === "tag" && label.purpose === "category" && held.some((fact) => fact.kind === label.name)) {
        throw fail(WireErrorCode.MemoryLabelInUse, `Facts have '${label.name}' as their kind`);
      }
      const renamed = name !== label.name;
      if (renamed) {
        held.forEach((fact) => {
          fact.kind = fact.kind === label.name ? name : fact.kind;
          fact.tags = fact.tags.map((tag) => (tag === label.name ? name : tag)).sort();
        });
        labels.delete(label.name);
        label.name = name;
        labels.set(name, label);
      }
      label.purpose = purpose;
      label.description = params.description === undefined ? label.description : params.description.trim();
      return { label: view(label), rewritten: renamed ? held.length : 0 };
    },
    "memory.labels.delete": (params) => {
      adminOnly();
      const label = labelOf(params.labelId);
      if (label.system) {
        throw fail("memory_label_system", `'${label.name}' is a system label: it cannot be removed`);
      }
      const held = carrying(label.name);
      const target = params.reassignTo === undefined ? null : (labels.get(nameOf(params.reassignTo)) ?? null);
      if (params.reassignTo !== undefined && (target === null || target.id === label.id)) {
        throw fail("memory_label_not_found", `No label '${params.reassignTo}' to reassign to`);
      }
      const asKind = held.filter((fact) => fact.kind === label.name);
      if (target !== null && asKind.length > 0 && target.purpose !== "category") {
        throw fail("memory_label_invalid", `'${target.name}' is a tag: facts that have '${label.name}' as their kind need a category`);
      }
      if (held.length > 0 && target === null && !(params.strip === true && asKind.length === 0)) {
        throw fail(WireErrorCode.MemoryLabelInUse, `${held.length} facts carry '${label.name}': give reassign_to`);
      }
      held.forEach((fact) => {
        fact.kind = target !== null && fact.kind === label.name ? target.name : fact.kind;
        fact.tags = [...new Set([...fact.tags.filter((tag) => tag !== label.name), ...(target !== null && fact.tags.includes(label.name) ? [target.name] : [])])].sort();
      });
      labels.delete(label.name);
      return { removed: true, rewritten: held.length };
    },
    "memory.search": (params) => {
      const mode = params.mode ?? SearchMode.hybrid;
      const query: Query = { mode, text: params.text ?? params.keywords?.join(" "), pattern: params.pattern, glob: params.glob };
      const match = compile(query);
      const tags = params.tags ?? [];
      const since = params.since === undefined ? null : Date.parse(params.since);
      const hits = [...facts.values()]
        .filter((fact) => (params.includeSuperseded === true ? true : fact.supersededBy === null))
        .filter((fact) => params.kinds === undefined || params.kinds.includes(fact.kind))
        .filter((fact) => tags.length === 0 || (params.tagsMode === "all" ? tags.every((tag) => fact.tags.includes(tag)) : tags.some((tag) => fact.tags.includes(tag))))
        .filter((fact) => since === null || Date.parse(fact.createdAt) >= since)
        .flatMap((fact) => {
          const relevance = match(fact.statement, `memory/${fact.sessionId}/${fact.id}`);
          return relevance === null ? [] : [{ fact, relevance }];
        })
        .sort((a, b) => b.relevance - a.relevance)
        .slice(0, params.limit ?? 20)
        .map(({ fact, relevance }) => ({ memory: fact, score: relevance, relevance, similarity: isSemanticMode(mode) ? relevance : null, sources: [fact.sessionId], memberIds: [] }));
      return { hits, semantic: isSemanticMode(mode), truncated: false, bound: null };
    },
  };

  return {
    script,
    extract(session, turn) {
      const found = /remember(?: that)?[:\s]+(.+)/i.exec(turn.userText);
      if (found !== null) {
        make(session, turn.id, "extracted", "fact", found[1]!.trim());
      }
    },
  };
}
