import { createHash } from "node:crypto";

import type { Init } from "./Init";

export type SessionPromptSystemPart = {
  kind: string;
  name: string;
  text: string;
};

export type SessionPromptTool = {
  name: string;
  description: string | null;
  parameters: unknown;
};

export type SessionPromptSnapshot = {
  tenant: string;
  digest: string;
  systemParts: SessionPromptSystemPart[];
  tools: SessionPromptTool[];
  createdAt: Date | null;
};

export function newSessionPromptSnapshot(init: Init<SessionPromptSnapshot, "tenant" | "digest">): SessionPromptSnapshot {
  return { systemParts: [], tools: [], createdAt: null, ...init };
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonical);
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return Object.fromEntries(entries.map(([key, item]) => [key, canonical(item)]));
  }
  return value;
}

/** Sha256 hex of the canonical JSON of the system parts and tools: same content, same digest. */
export function promptDigest(
  systemParts: readonly SessionPromptSystemPart[],
  tools: readonly (Omit<SessionPromptTool, "description"> & { description?: string | null })[],
): string {
  const normalised = tools.map((tool) => ({ ...tool, description: tool.description ?? null }));
  return createHash("sha256").update(JSON.stringify(canonical({ systemParts, tools: normalised }))).digest("hex");
}
