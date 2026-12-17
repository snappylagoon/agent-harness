import type { ReactNode } from "react";

import type { MethodParams } from "@agent-harness/client-sdk";

import type { HeaderApi } from "../screens/chat/HeaderActions";
import type { TurnRow } from "../features/chat/TurnActionEntries";
import { SLOT_CARDINALITY, UiSlot as ContractSlot } from "./Mirror.generated";

// THE SLOT REGISTRY (docs/specs/UI_SLOTS.md). A slot is a named place in the UI that takes contributions. A contribution has a namespaced id
// (`<owner>/<id>`), an order, an optional `when` and a `render`. The built-ins register here too, so the list is never empty and a plugin's
// entry sorts with them. One registry per mounted app (`SlotsProvider`), so a test mounts its own and nothing is shared between two apps.

/** A pill of the message as `turns.start` carries it (`{kind, id, label?}`). */
export type ContextReference = NonNullable<MethodParams<"turns.start">["references"]>[number];

/** The slot ids: the contract's table (the generated mirror). */
export const UiSlot = ContractSlot;
export type UiSlot = (typeof UiSlot)[keyof typeof UiSlot];

const SLOTS: readonly string[] = Object.values(UiSlot);
export const isUiSlot = (value: string): value is UiSlot => SLOTS.includes(value);

/** The highest manifest contract this app understands; an entry that needs a higher one is skipped, as an unknown client action is. */
export const APP_CONTRACT = 8;

/** What `when` is evaluated against. Every context carries what it knows of these. */
export type SlotFacts = {
  readonly route?: string | null;
  readonly sessionType?: string | null;
  readonly tool?: string | null;
};

export type NavSlotContext = SlotFacts & { readonly activeRoute: string | null };
/** The right sidebar: the session or the project the person has open, for the `${session.id}` and `${project.id}` its text may use. */
export type SidebarSlotContext = SlotFacts & { readonly sessionId?: string; readonly projectId?: string };
/** A plugin pane of the dock (`app.pane`): the id of the pane in the layout. */
export type PaneSlotContext = SlotFacts & { readonly paneId?: string };
/** `header`: what the chat header hands its own (built-in) buttons: the state they act on. A plugin entry has no use for it. */
export type SessionSlotContext = SlotFacts & { readonly sessionId: string; readonly header?: HeaderApi };
/** `row`: what the turn card hands its own (built-in) actions: the turn, its handlers and its state. A plugin entry has no use for it. */
export type TurnSlotContext = SlotFacts & { readonly sessionId: string; readonly turnId: string; readonly turnState: string; readonly row?: TurnRow };
export type ToolCallSlotContext = SlotFacts & { readonly sessionId: string; readonly turnId: string; readonly toolName: string; readonly input: unknown; readonly output: unknown };
/** What the settings page hands a tab: the caller is an operator or not, and the host report (typed by the built-in tabs that read it). */
export type SettingsSlotContext = SlotFacts & { readonly operator?: boolean; readonly report?: unknown; readonly explainKey?: string | null };
/** The palette hands an item what it needs to act: `run` closes the palette and then does the act; the theme is the one in force. */
export type PaletteSlotContext = SlotFacts & { readonly run: (act: () => void) => void; readonly theme: "light" | "dark"; readonly setTheme: (theme: "light" | "dark") => void };

/** The composer's replacement gets what the built-in has: the session (none on the new-session landing), whether a turn runs, and the host's send and stop. */
export type ComposerSlotContext = SlotFacts & {
  readonly sessionId?: string;
  readonly running: boolean;
  readonly send: (text: string, files: readonly File[], references?: readonly ContextReference[]) => Promise<void>;
  readonly stop?: () => void;
};

/** The context each slot hands its contributions: the public API of the slot, versioned with the contract. */
export type SlotContexts = {
  readonly [UiSlot.AppNavItem]: NavSlotContext;
  readonly [UiSlot.TurnAssistantActions]: TurnSlotContext;
  readonly [UiSlot.TurnUserActions]: TurnSlotContext;
  readonly [UiSlot.ChatHeaderActions]: SessionSlotContext;
  readonly [UiSlot.TurnPartTool]: ToolCallSlotContext;
  readonly [UiSlot.SettingsTab]: SettingsSlotContext;
  readonly [UiSlot.ChatThreadBefore]: SessionSlotContext;
  readonly [UiSlot.ChatThreadAfter]: SessionSlotContext;
  readonly [UiSlot.ChatThreadEmpty]: SessionSlotContext;
  readonly [UiSlot.ChatAside]: SessionSlotContext;
  readonly [UiSlot.TurnBefore]: TurnSlotContext;
  readonly [UiSlot.TurnAfter]: TurnSlotContext;
  readonly [UiSlot.TurnUserMessageBefore]: TurnSlotContext;
  readonly [UiSlot.TurnUserMessageAfter]: TurnSlotContext;
  readonly [UiSlot.TurnAssistantMessageBefore]: TurnSlotContext;
  readonly [UiSlot.TurnAssistantMessageAfter]: TurnSlotContext;
  readonly [UiSlot.TurnPanel]: TurnSlotContext;
  readonly [UiSlot.TurnHistory]: TurnSlotContext;
  readonly [UiSlot.TurnStateBadge]: TurnSlotContext;
  readonly [UiSlot.TurnPartReasoning]: TurnSlotContext;
  readonly [UiSlot.ChatComposerContextMenu]: SessionSlotContext;
  readonly [UiSlot.PaletteItem]: PaletteSlotContext;
  readonly [UiSlot.AppSidebarRight]: SidebarSlotContext;
  readonly [UiSlot.AppFloating]: SlotFacts;
  readonly [UiSlot.AppPane]: PaneSlotContext;
  readonly [UiSlot.ChatComposer]: ComposerSlotContext;
};

/** Where a contribution stands in its list, for a slot that lays its items out together (the nav bar aligns its first and last tooltip). */
export type SlotPosition = { readonly index: number; readonly count: number };

/**
 * A closed predicate over the facts, data only so a manifest can carry it. A leaf holds fields that must all match; `all`, `any` and `not`
 * combine. No expressions and no patterns.
 */
export type When =
  | { readonly route?: string; readonly session_type?: string; readonly tool?: string }
  | { readonly all: readonly When[] }
  | { readonly any: readonly When[] }
  | { readonly not: When };

/** Who put the entry in: the app itself (`builtin`) or a plugin's manifest (`plugin`). */
export type ContributionSource = "builtin" | "plugin";

export type Contribution<S extends UiSlot = UiSlot> = {
  readonly slot: S;
  /** `register` stamps `builtin` unless told otherwise; `replaceOwner` (the manifest sync) always stamps `plugin`. */
  readonly source?: ContributionSource;
  /** A built-in that a plugin entry may replace in a `one` slot. Without it a built-in always wins. */
  readonly replaceable?: boolean;
  /** Among plugin entries of a `one` slot the lowest wins (default 0, the contract's rule; the built-in is at 0). */
  readonly priority?: number;
  /** A plugin entry that shows nothing and takes the built-in `replaces` out of the list (needs `replaces`). */
  readonly hidden?: boolean;
  /** The built-in id (`app/<name>`) this entry takes out of the list; honoured only when that built-in is `replaceable`, never for the protected ones. */
  readonly replaces?: string;
  /** Sort right after this id (a built-in or another entry of the slot). */
  readonly after?: string;
  /** In the nav: the group the item joins (`start`, `end`, or the Options menu). Without it, the plugin's items follow the start group. */
  readonly place?: "start" | "end" | "options";
  /** What the Options menu draws for a nav entry placed in `options`. */
  readonly menu?: () => ReactNode;
  /** Keyed slots only (a tool name): the entry applies to that key. An entry with no key applies to every key. */
  readonly key?: string;
  /** `<owner>/<id>`: the owner is a plugin name, `config` or `app`. */
  readonly id: string;
  readonly order: number;
  readonly when?: When;
  /** The manifest contract the entry was written for; above `APP_CONTRACT` it is skipped. Built-ins leave it out. */
  readonly contract?: number;
  readonly render: (ctx: SlotContexts[S], position: SlotPosition) => ReactNode;
  /** A floating entry: where its window first opens, and its width (a person drags it after; the surface keeps that). */
  readonly defaultPosition?: { readonly x: number; readonly y: number };
  readonly width?: number;
  /** A name for the entry where the host lists it (a settings tab's trigger). */
  readonly label?: string;
  /** What a panel entry shows as a screen (`/x/<owner>/<id>`); the nav item's own `render` is only its button. */
  readonly panel?: () => ReactNode;
};

/** A contribution with its context erased: how the registry holds them, and what a plugin's set is made of (the slot says what the context is). */
export type AnyContribution = Omit<Contribution, "render"> & { readonly render: (ctx: never, position: SlotPosition) => ReactNode };

export type SlotRegistry = {
  /** Add one entry. Returns the remover. A bad or duplicate id is refused with a warning and a remover that does nothing. */
  readonly register: <S extends UiSlot>(contribution: Contribution<S>) => () => void;
  /** Make `owner`'s entries exactly `contributions` (a plugin reload), with one notification. Entries of another owner are refused. */
  readonly replaceOwner: (owner: string, contributions: readonly AnyContribution[]) => void;
  /** The entries of `slot` for `key` and these facts, in order (`order`, then id). */
  readonly list: <S extends UiSlot>(slot: S, facts: SlotFacts, key?: string) => readonly Contribution<S>[];
  /** The ids of the built-ins plugin entries take out of `slot` (`replaces`): a registered one only when it is `replaceable`; one the registry does not hold (a route button) when the id is not protected. */
  readonly replaced: (slot: UiSlot, facts: SlotFacts, key?: string) => ReadonlySet<string>;
  /** One entry by its namespaced id, or undefined. */
  readonly get: (id: string) => AnyContribution | undefined;
  readonly subscribe: (listener: () => void) => () => void;
  /** Grows on every change, for `useSyncExternalStore`. */
  readonly version: () => number;
};

const ID = /^([a-z0-9_-]+)\/[a-z0-9_.-]+$/;

/** The owner part of a namespaced id, or null when the id is not one. */
export const ownerOf = (id: string): string | null => ID.exec(id)?.[1] ?? null;

/** Does `when` hold for these facts? An absent `when` holds. */
export function holds(when: When | undefined, facts: SlotFacts): boolean {
  if (when === undefined) {
    return true;
  }
  if ("all" in when) {
    return when.all.every((part) => holds(part, facts));
  }
  if ("any" in when) {
    return when.any.some((part) => holds(part, facts));
  }
  if ("not" in when) {
    return !holds(when.not, facts);
  }
  return (
    (when.route === undefined || when.route === facts.route) &&
    (when.session_type === undefined || when.session_type === facts.sessionType) &&
    (when.tool === undefined || when.tool === facts.tool)
  );
}

const byOrder = (a: AnyContribution, b: AnyContribution): number => a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** `many` unless the contract says the slot shows one entry. The app-only slots are `many`. */
const cardinalityOf = (slot: UiSlot): "many" | "one" => (SLOT_CARDINALITY as Readonly<Record<string, "many" | "one">>)[slot] ?? "many";

/**
 * The entry a `one` slot shows, as a list of zero or one. A built-in wins unless it is `replaceable`; then the plugin entry with the lowest
 * `priority` (then the first by order and id) takes its place.
 */
function winnerOf(sorted: readonly AnyContribution[]): readonly AnyContribution[] {
  const builtin = sorted.find((entry) => entry.source !== "plugin");
  if (builtin !== undefined && builtin.replaceable !== true) {
    return [builtin];
  }
  const best = sorted.filter((entry) => entry.source === "plugin").reduce<AnyContribution | undefined>((top, entry) => (top === undefined || (entry.priority ?? 0) < (top.priority ?? 0) ? entry : top), undefined);
  const winner = best ?? builtin;
  return winner === undefined ? [] : [winner];
}

/** Surfaces no plugin may replace or hide (the contract's `UI_PROTECTED_BUILTINS`). */
export const PROTECTED_BUILTINS: readonly string[] = ["app/approval", "app/send", "app/stop", "app/settings"];

/** Put each `after` entry right behind its target when the target is in the list; one whose target is absent stays where `order` put it. */
function placeAfter(sorted: readonly AnyContribution[]): readonly AnyContribution[] {
  const ids = new Set(sorted.map((entry) => entry.id));
  const moving = sorted.filter((entry) => entry.after !== undefined && entry.after !== entry.id && ids.has(entry.after));
  const movingIds = new Set(moving.map((entry) => entry.id));
  const out = sorted.filter((entry) => !movingIds.has(entry.id));
  for (const entry of moving) {
    let at = out.findIndex((other) => other.id === entry.after) + 1;
    while (at < out.length && movingIds.has(out[at]!.id) && out[at]!.after === entry.after) {
      at += 1;
    }
    out.splice(at, 0, entry);
  }
  return out;
}

export function createSlotRegistry(warn: (message: string) => void = (message) => console.warn(message)): SlotRegistry {
  const entries = new Map<string, AnyContribution>();
  const listeners = new Set<() => void>();
  let version = 0;
  const changed = (): void => {
    version += 1;
    listeners.forEach((listener) => listener());
  };

  /** The reason an entry cannot be added, or null. */
  const refusal = (contribution: AnyContribution): string | null => {
    if (!isUiSlot(contribution.slot)) {
      return `unknown slot "${contribution.slot}" (owner "${ownerOf(contribution.id) ?? contribution.id}")`;
    }
    if (ownerOf(contribution.id) === null) {
      return `"${contribution.id}" is not a namespaced id (<owner>/<id>)`;
    }
    if (!Number.isFinite(contribution.order)) {
      return "the order is not a number";
    }
    if (entries.has(contribution.id)) {
      return "the id is taken";
    }
    return null;
  };

  const add = (contribution: AnyContribution): boolean => {
    const reason = refusal(contribution);
    if (reason !== null) {
      warn(`UI slot entry "${contribution.id}" refused: ${reason}`);
      return false;
    }
    entries.set(contribution.id, { ...contribution, source: contribution.source ?? "builtin" });
    return true;
  };

  const matches = (slot: UiSlot, facts: SlotFacts, key?: string): AnyContribution[] =>
    [...entries.values()].filter(
      (entry) =>
        entry.slot === slot &&
        (entry.key === undefined || entry.key === key) &&
        (entry.contract === undefined || entry.contract <= APP_CONTRACT) &&
        holds(entry.when, facts),
    );

  /** The ids a plugin entry's `replaces` names that count: not protected, and, when the registry holds that built-in, one marked `replaceable`. */
  const replacedTargets = (slot: UiSlot, shown: readonly AnyContribution[]): ReadonlySet<string> => {
    const out = new Set<string>();
    for (const entry of shown) {
      const target = entry.replaces;
      if (entry.source !== "plugin" || target === undefined || PROTECTED_BUILTINS.includes(target)) {
        continue;
      }
      // an id held in another slot is another surface (the settings tab `app/models` is not the nav's `models` button)
      const held = entries.get(target)?.slot === slot ? entries.get(target) : undefined;
      if (held === undefined || (held.source !== "plugin" && held.replaceable === true)) {
        out.add(target);
      }
    }
    return out;
  };

  return {
    register: (contribution) => {
      if (!add(contribution as unknown as AnyContribution)) {
        return () => {};
      }
      const stored = entries.get(contribution.id);
      changed();
      return () => {
        if (entries.get(contribution.id) === stored) {
          entries.delete(contribution.id);
          changed();
        }
      };
    },
    replaceOwner: (owner, contributions) => {
      for (const [id] of entries) {
        if (ownerOf(id) === owner) {
          entries.delete(id);
        }
      }
      for (const contribution of contributions) {
        if (ownerOf(contribution.id) === owner) {
          add({ ...contribution, source: "plugin" });
        } else {
          warn(`UI slot entry "${contribution.id}" refused: it is not under owner "${owner}"`);
        }
      }
      changed();
    },
    list: <S extends UiSlot>(slot: S, facts: SlotFacts, key?: string): readonly Contribution<S>[] => {
      const matching = matches(slot, facts, key);
      const gone = replacedTargets(slot, matching);
      // a keyed entry comes before an unkeyed one: the tool's own renderer is the first, so it wins over the generic one
      const sorted = matching
        .filter((entry) => entry.hidden !== true && !gone.has(entry.id))
        .sort((x, y) => (key === undefined ? 0 : Number(y.key !== undefined) - Number(x.key !== undefined)) || byOrder(x, y));
      return (cardinalityOf(slot) === "one" ? winnerOf(sorted) : placeAfter(sorted)) as unknown as readonly Contribution<S>[];
    },
    replaced: (slot, facts, key) => replacedTargets(slot, matches(slot, facts, key)),
    get: (id) => entries.get(id),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    version: () => version,
  };
}
