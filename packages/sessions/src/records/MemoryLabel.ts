import { newId } from "@agent-harness/core/Ids";
import { DEFAULT_MEMORY_KINDS } from "./Settings";
import type { Init } from "./Init";

/**
 * The memory label registry: one row per name a fact may carry, per tenant (docs/MEMORY.md, "Labels").
 *
 * A fact has one `kind` (its category) and up to twelve `tags`. Both are labels of the same registry: a label's `purpose` says
 * where it may stand. A `category` label may be a fact's kind (and a tag too); a `tag` label may only be a tag. The platform
 * seeds the four kinds the operations always had as `system` labels (`origin: seed`): they cannot be removed or renamed, and
 * only their description may change. Every other label is a person's (`user`) or a model's (`model`), and is free to edit
 * and remove. A name is unique per tenant, compared lower case (a name is kept as `normalTag` writes it).
 */

export const MemoryLabelPurpose = {
  /** May be a fact's kind, and a tag. */
  Category: "category",
  /** A tag only. */
  Tag: "tag",
} as const;
export type MemoryLabelPurpose = (typeof MemoryLabelPurpose)[keyof typeof MemoryLabelPurpose];

export const MemoryLabelOrigin = {
  /** Seeded by the platform: the system labels. */
  Seed: "seed",
  /** Made by a person. */
  User: "user",
  /** Proposed by the model while it extracted facts, with new labels allowed. */
  Model: "model",
} as const;
export type MemoryLabelOrigin = (typeof MemoryLabelOrigin)[keyof typeof MemoryLabelOrigin];

export type SessionMemoryLabel = {
  id: string;
  tenant: string;
  /** Normal form (`normalTag`): lower case, at most 64 characters. Unique in the tenant. */
  name: string;
  purpose: MemoryLabelPurpose;
  /** A system label: cannot be removed or renamed. */
  system: boolean;
  /** Said to the extraction model, as data, beside the name. */
  description: string;
  origin: MemoryLabelOrigin;
  createdBy: string | null;
  createdAt: Date | null;
};

export function newSessionMemoryLabel(init: Init<SessionMemoryLabel, "tenant" | "name">): SessionMemoryLabel {
  return {
    id: newId(),
    purpose: MemoryLabelPurpose.Tag,
    system: false,
    description: "",
    origin: MemoryLabelOrigin.User,
    createdBy: null,
    createdAt: null,
    ...init,
  };
}

/** What the system labels mean, said to the extraction model. */
const SYSTEM_DESCRIPTIONS: Readonly<Record<string, string>> = {
  fact: "something that is true about the person, their work or the world",
  preference: "how the person likes things done",
  decision: "something that was decided, and usually why",
  procedure: "how something is done, step by step",
};

/** The labels seeded in every tenant: today's four kinds, as `system` categories. */
export const SYSTEM_MEMORY_LABELS: readonly Pick<SessionMemoryLabel, "name" | "purpose" | "description">[] = DEFAULT_MEMORY_KINDS.map((name) => ({
  name,
  purpose: MemoryLabelPurpose.Category,
  description: SYSTEM_DESCRIPTIONS[name] ?? "",
}));
