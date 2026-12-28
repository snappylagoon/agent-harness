import { newId } from "@agent-harness/core/Authoring";
import { DEFAULT_MEMORY_KINDS } from "./Settings";
import type { Init } from "./Init";


export const MemoryLabelPurpose = {
  Category: "category",
  Tag: "tag",
} as const;
export type MemoryLabelPurpose = (typeof MemoryLabelPurpose)[keyof typeof MemoryLabelPurpose];

export const MemoryLabelOrigin = {
  Seed: "seed",
  User: "user",
  Model: "model",
} as const;
export type MemoryLabelOrigin = (typeof MemoryLabelOrigin)[keyof typeof MemoryLabelOrigin];

export type SessionMemoryLabel = {
  id: string;
  tenant: string;
  name: string;
  purpose: MemoryLabelPurpose;
  system: boolean;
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

const SYSTEM_DESCRIPTIONS: Readonly<Record<string, string>> = {
  fact: "something that is true about the person, their work or the world",
  preference: "how the person likes things done",
  decision: "something that was decided, and usually why",
  procedure: "how something is done, step by step",
};

export const SYSTEM_MEMORY_LABELS: readonly Pick<SessionMemoryLabel, "name" | "purpose" | "description">[] = DEFAULT_MEMORY_KINDS.map((name) => ({
  name,
  purpose: MemoryLabelPurpose.Category,
  description: SYSTEM_DESCRIPTIONS[name] ?? "",
}));
