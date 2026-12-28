import { z } from "zod";

import {
  AiRole,
  AiUsageSchema,
  aiMessageExtensions,
  aiMessageFromText,
  aiMessageToolResults,
  aiMessageToolUses,
  defineExtension,
  type AiExtension,
  type AiMessage,
} from "@agent-harness/core/Authoring";
import { CATALOG_TOOLS } from "@agent-harness/core/CatalogNames";
import { SKILLS_TOOL } from "../tools/BuiltinNames";
import { skillExpanded } from "../skills/Listing";
import { STEP, hiddenIds } from "./Messages";
import type { Definition } from "./Messages";


export const CATALOG_MESSAGE_ID = "tool-catalog";

export const AiCatalogShownExtension = defineExtension("catalog_shown", {
  digest: z.string().min(1),
  text: z.string(),
});
export const AiCatalogShownSchema = AiCatalogShownExtension.schema;
export type AiCatalogShown = z.infer<typeof AiCatalogShownSchema>;

export const AiToolsLoadedExtension = defineExtension("tools_loaded", {
  tools: z.array(z.string().min(1)).readonly(),
  by: z.string().min(1),
});
export const AiToolsLoadedSchema = AiToolsLoadedExtension.schema;
export type AiToolsLoaded = z.infer<typeof AiToolsLoadedSchema>;

export const SKILL_LOADED_BY = "skill";

export const SkillToolWhy = {
  Denied: "denied",
  Disabled: "disabled",
  Missing: "missing",
  DeferredRefused: "deferred_refused",
} as const;
export type SkillToolWhy = (typeof SkillToolWhy)[keyof typeof SkillToolWhy];
export const SkillToolWhySchema = z.enum(SkillToolWhy);

function liveLatest<T extends AiExtension>(messages: Iterable<AiMessage>, definition: Definition<T>): T | null {
  const all = [...messages];
  const hidden = hiddenIds(all);
  let anchor: AiMessage | null = null;
  let found: T | null = null;
  for (const message of all) {
    if (message.role === STEP) {
      for (const record of aiMessageExtensions(message, definition)) {
        if (anchor !== null && anchor.id !== null && !hidden.has(anchor.id)) {
          found = record;
        }
      }
    } else if (message.role.sent) {
      anchor = message;
    }
  }
  return found;
}

export function catalogShownIn(messages: Iterable<AiMessage>): AiCatalogShown | null {
  return liveLatest(messages, AiCatalogShownExtension);
}

export function namesLoadedBy(output: string): string[] {
  const names: string[] = [];
  for (const line of output.split("\n")) {
    const found = /^(?:Already loaded|Loaded): (.+)$/.exec(line.trim());
    if (found !== null) {
      names.push(...(found[1] ?? "").split(", ").map((name) => name.trim()).filter((name) => name !== ""));
    }
  }
  return names;
}

export function loadedIn(messages: Iterable<AiMessage>): Set<string> {
  const loaded = new Set<string>();
  const calls = new Set<string>();
  for (const message of messages) {
    if (message.role === STEP) {
      for (const record of aiMessageExtensions(message, AiToolsLoadedExtension)) {
        record.tools.forEach((name) => loaded.add(name));
      }
      continue;
    }
    for (const use of aiMessageToolUses(message)) {
      if (use.name === CATALOG_TOOLS.LoadTools) {
        calls.add(use.toolUseId);
      }
      loaded.add(use.name);
    }
    for (const result of aiMessageToolResults(message)) {
      if (calls.has(result.toolUseId) && !result.isError) {
        namesLoadedBy(result.output).forEach((name) => loaded.add(name));
      }
    }
  }
  return loaded;
}

export function catalogMessage(record: AiCatalogShown, before: string): AiMessage {
  return aiMessageFromText(AiRole.USER, record.text, { id: `${CATALOG_MESSAGE_ID}:${before}` });
}

export function withCatalog(messages: readonly AiMessage[], sent: readonly AiMessage[]): readonly AiMessage[] {
  const before = new Map<string, AiMessage>();
  let first: AiMessage | null = null;
  for (const message of messages) {
    if (message.role === STEP) {
      for (const record of aiMessageExtensions(message, AiCatalogShownExtension)) {
        if (first?.id !== null && first !== null) {
          before.set(first.id as string, catalogMessage(record, first.id as string));
        }
      }
    } else if (message.role.sent) {
      first = message;
    }
  }
  if (before.size === 0) {
    return sent;
  }
  return sent.flatMap((message) => {
    const injected = message.id !== null ? before.get(message.id) : undefined;
    return injected !== undefined ? [injected, message] : [message];
  });
}


/** Why a catalog_selected record has no model pick behind it. */
export const CatalogSkipped = {
  FewEntries: "few_entries",
} as const;
export type CatalogSkipped = (typeof CatalogSkipped)[keyof typeof CatalogSkipped];

export const AiCatalogSelectedExtension = defineExtension("catalog_selected", {
  node: z.string().min(1),
  skills: z.array(z.string()).readonly(),
  tools: z.array(z.string()).readonly(),
  reason: z.string().default(""),
  address: z.string().min(1).optional(),
  usage: AiUsageSchema.optional(),
  /** Set when no model ran: every unloaded tool and on-demand skill was taken. */
  skipped: z.enum(CatalogSkipped).optional(),
  /** Milliseconds the pick took (from the operation run); absent when skipped. */
  durationMs: z.number().int().nonnegative().optional(),
});
export const AiCatalogSelectedSchema = AiCatalogSelectedExtension.schema;
export type AiCatalogSelected = z.infer<typeof AiCatalogSelectedSchema>;

export const SKILLS_NOTE_ID = "skills-note";

export const AiSkillsSuggestedExtension = defineExtension("skills_suggested", {
  picks: z.array(z.string()).readonly(),
  text: z.string(),
});
export const AiSkillsSuggestedSchema = AiSkillsSuggestedExtension.schema;
export type AiSkillsSuggested = z.infer<typeof AiSkillsSuggestedSchema>;

export function skillsSuggestedIn(messages: Iterable<AiMessage>): AiSkillsSuggested | null {
  return liveLatest(messages, AiSkillsSuggestedExtension);
}

export function skillsLoadedIn(messages: Iterable<AiMessage>): Set<string> {
  const loaded = new Set<string>();
  const asked = new Map<string, string>();
  for (const message of messages) {
    if (message.role === STEP) {
      continue;
    }
    for (const use of aiMessageToolUses(message)) {
      const asInput = use.input as { skill_name?: unknown; op?: unknown } | null;
      const named = asInput?.skill_name;
      if (use.name === SKILLS_TOOL && typeof named === "string" && (asInput?.op === undefined || asInput.op === "load")) {
        asked.set(use.toolUseId, named);
      }
    }
    for (const result of aiMessageToolResults(message)) {
      const named = asked.get(result.toolUseId);
      if (named !== undefined && !result.isError && skillExpanded(result.output)) {
        loaded.add(named);
      }
    }
  }
  return loaded;
}

export function withSkillsNote(messages: readonly AiMessage[], sent: readonly AiMessage[]): readonly AiMessage[] {
  const after = new Map<string, AiMessage>();
  let first: AiMessage | null = null;
  for (const message of messages) {
    if (message.role === STEP) {
      for (const record of aiMessageExtensions(message, AiSkillsSuggestedExtension)) {
        if (record.text !== "" && first?.id !== null && first !== null) {
          after.set(first.id as string, aiMessageFromText(AiRole.USER, record.text, { id: `${SKILLS_NOTE_ID}:${first.id as string}` }));
        }
      }
    } else if (message.role.sent) {
      first = message;
    }
  }
  if (after.size === 0) {
    return sent;
  }
  return sent.flatMap((message) => {
    const injected = message.id !== null ? after.get(message.id) : undefined;
    return injected !== undefined ? [message, injected] : [message];
  });
}
