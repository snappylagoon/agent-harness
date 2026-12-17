import { z } from "zod";

import { AiRole, AiUsageSchema, CATALOG_TOOLS, aiMessageExtensions, aiMessageFromText, aiMessageToolResults, aiMessageToolUses, defineExtension, type AiExtension, type AiMessage } from "@agent-harness/core";
import { SKILLS_TOOL, skillExpanded } from "../SkillsTool";
import { STEP, hiddenIds } from "./Messages";
import type { Definition } from "./Messages";

/**
 * The records of the lazy catalog (docs/specs/LAZY_CATALOG_PLAN.md): what a turn showed the model, and what it loaded.
 *
 *     AiCatalogShown({ digest, text })    the catalog message, stored when its text changed
 *     AiToolsLoaded({ tools, by })        names added to the session's loaded set by something other than a `load_tools` call
 *
 * Both are step records in the transcript, so a resumed or forked session has them back from its stored messages.
 *
 * **The catalog message is stored, not transient.** `aiAgentContextToContext` renders each `AiCatalogShown` as one `user`
 * message right before the first message of the turn that stored it, and from then on every request holds the same bytes at
 * the same place, so the cached prefix runs through it. It is appended only when its digest differs from the latest one, and
 * its text says it replaces any earlier catalog.
 *
 * **The loaded set is the union of every record**: the names of the `AiToolsLoaded` records and the names a succeeded
 * `load_tools` call answered with (`Loaded: ...`, `Already loaded: ...`). A call is a record already, so the tool writes
 * nothing of its own; the set only ever grows.
 */

/** The injected message's id prefix: one per stored catalog, `tool-catalog:` and the id of its turn's first message. */
export const CATALOG_MESSAGE_ID = "tool-catalog";

export const AiCatalogShownExtension = defineExtension("catalog_shown", {
  /** A hash of `text`: what decides that the catalog changed. */
  digest: z.string().min(1),
  /** The message as the model read it. */
  text: z.string(),
});
export const AiCatalogShownSchema = AiCatalogShownExtension.schema;
export type AiCatalogShown = z.infer<typeof AiCatalogShownSchema>;

export const AiToolsLoadedExtension = defineExtension("tools_loaded", {
  /** Registry names (`server___tool`). */
  tools: z.array(z.string().min(1)).readonly(),
  /** What added them: `catalogue.select` for the per-request check. */
  by: z.string().min(1),
});
export const AiToolsLoadedSchema = AiToolsLoadedExtension.schema;
export type AiToolsLoaded = z.infer<typeof AiToolsLoadedSchema>;

/** The `by` of an `AiToolsLoaded` record a skill's `allowed-tools` made. */
export const SKILL_LOADED_BY = "skill";

/** Why a tool a skill names could not be loaded for the turn (the visible warning, never a grant). */
export const SkillToolWhy = {
  /** A permission rule denies it, or it needs an approval nobody here can give. */
  Denied: "denied",
  /** It exists, but the session does not enable it or no runtime serves it. */
  Disabled: "disabled",
  /** No tool of that name exists. */
  Missing: "missing",
  /** It is in the catalog, but the catalog refused to load it. */
  DeferredRefused: "deferred_refused",
} as const;
export type SkillToolWhy = (typeof SkillToolWhy)[keyof typeof SkillToolWhy];
export const SkillToolWhySchema = z.enum(SkillToolWhy);

/**
 * The latest record of `definition` whose anchor is still in what the model is sent, or `null`. The anchor is the sent message
 * just before the record (the turn's first). A record whose anchor a summary hides or a window cut is treated as absent, because
 * the message it is rendered as goes with that anchor: the owner then stores it again.
 */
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

/** The latest catalog message the transcript stored (and still shows), or `null` while none was. */
export function catalogShownIn(messages: Iterable<AiMessage>): AiCatalogShown | null {
  return liveLatest(messages, AiCatalogShownExtension);
}

/** The names a `load_tools` answer says are loaded: its `Loaded:` and `Already loaded:` lines. */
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

/** The session's loaded set, from its stored messages: every record, every succeeded `load_tools` call, and every tool the messages call. Grow-only. */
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
      // a tool the history calls must stay declared (the provider rule), whatever cut or changed the record of its loading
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

/** The `user` message a stored catalog is rendered as, ahead of the message `before` (its turn's first). */
export function catalogMessage(record: AiCatalogShown, before: string): AiMessage {
  return aiMessageFromText(AiRole.USER, record.text, { id: `${CATALOG_MESSAGE_ID}:${before}` });
}

/**
 * `sent` with each stored catalog as the message it was injected as, right before the first message of the turn it was
 * stored in (the message sent just before its record: the catalog is stored right after the turn's user message). A record
 * with no such message to anchor on goes with the message it stood in for.
 */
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

// ── the per-request check (`catalogue.select`, docs/specs/LAZY_CATALOG_PLAN.md, phase L2) ─────────────────────────────

/** What the check chose, for the audit and the events: the tools it added to the loaded set and the skills it only showed. */
export const AiCatalogSelectedExtension = defineExtension("catalog_selected", {
  node: z.string().min(1),
  /** Skill names the model may want (never loaded by the check). */
  skills: z.array(z.string()).readonly(),
  /** Registry names added to the loaded set now (those already offered are not here). */
  tools: z.array(z.string()).readonly(),
  reason: z.string().default(""),
  address: z.string().min(1),
  usage: AiUsageSchema,
});
export const AiCatalogSelectedSchema = AiCatalogSelectedExtension.schema;
export type AiCatalogSelected = z.infer<typeof AiCatalogSelectedSchema>;

/** The id prefix of the injected skills note. */
export const SKILLS_NOTE_ID = "skills-note";

/**
 * The note a turn shows about skills that may fit its request: stored once, when its picks differ from the latest turn's. A turn
 * that picks none stores a record with no `text`, so the next turn compares against it. Only names and descriptions: never a body.
 */
export const AiSkillsSuggestedExtension = defineExtension("skills_suggested", {
  /** The picked skill names, sorted: what "the same picks" compares. */
  picks: z.array(z.string()).readonly(),
  /** The message as the model reads it; empty when nothing was picked. */
  text: z.string(),
});
export const AiSkillsSuggestedSchema = AiSkillsSuggestedExtension.schema;
export type AiSkillsSuggested = z.infer<typeof AiSkillsSuggestedSchema>;

/** The latest skills note the transcript stored (possibly an empty one), or `null` while none was. */
export function skillsSuggestedIn(messages: Iterable<AiMessage>): AiSkillsSuggested | null {
  return liveLatest(messages, AiSkillsSuggestedExtension);
}

/** The skills whose body the model took in this transcript: each succeeded `skills` call. */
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

/**
 * `sent` with each stored skills note as the message it was injected as, right after the message the turn began with (the
 * sent message just before its record: the check runs before the turn's first model call). Built from the record each time,
 * so a later request holds the same bytes at the same place.
 */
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
