import type { ReactNode } from "react";

import type { MethodParams } from "@agent-harness/client-sdk";

import type { HeaderApi } from "../screens/chat/HeaderActions";
import type { TurnRow } from "../features/chat/TurnActionEntries";
import { APP_CONTRACT, SLOT_CARDINALITY, UiSlot as ContractSlot } from "./Mirror.generated";


export type ContextReference = NonNullable<MethodParams<"turns.start">["references"]>[number];

/** How a message reaches a running turn: `queue` waits for the next turn, `steer` goes into the running turn. */
export const SendDelivery = { Queue: "queue", Steer: "steer" } as const;
export type SendDelivery = (typeof SendDelivery)[keyof typeof SendDelivery];

export const UiSlot = ContractSlot;
export type UiSlot = (typeof UiSlot)[keyof typeof UiSlot];

const SLOTS: readonly string[] = Object.values(UiSlot);
export const isUiSlot = (value: string): value is UiSlot => SLOTS.includes(value);

export { APP_CONTRACT };

export type SlotFacts = {
  readonly route?: string | null;
  readonly sessionType?: string | null;
  readonly tool?: string | null;
};

export type NavSlotContext = SlotFacts & { readonly activeRoute: string | null };
export type SidebarSlotContext = SlotFacts & { readonly sessionId?: string; readonly projectId?: string };
export type PaneSlotContext = SlotFacts & { readonly paneId?: string };
export type SessionSlotContext = SlotFacts & { readonly sessionId: string; readonly header?: HeaderApi };
export type ComposerPanel = { readonly label: string; readonly content: ReactNode };
export type ComposerMenuSlotContext = SlotFacts & { readonly sessionId?: string; readonly renderPanel?: (panel: ComposerPanel) => ReactNode };
export type TurnSlotContext = SlotFacts & { readonly sessionId: string; readonly turnId: string; readonly turnState: string; readonly row?: TurnRow };
export type ToolCallSlotContext = SlotFacts & { readonly sessionId: string; readonly turnId: string; readonly toolName: string; readonly input: unknown; readonly output: unknown };
export type SettingsSlotContext = SlotFacts & { readonly operator?: boolean; readonly report?: unknown; readonly explainKey?: string | null };
export type PaletteSlotContext = SlotFacts & { readonly run: (act: () => void) => void; readonly theme: "light" | "dark"; readonly setTheme: (theme: "light" | "dark") => void };

export type ComposerSlotContext = SlotFacts & {
  readonly sessionId?: string;
  readonly running: boolean;
  readonly send: (text: string, files: readonly File[], references?: readonly ContextReference[], delivery?: SendDelivery) => Promise<void>;
  readonly stop?: () => void;
};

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
  readonly [UiSlot.ChatComposerContextMenu]: ComposerMenuSlotContext;
  readonly [UiSlot.PaletteItem]: PaletteSlotContext;
  readonly [UiSlot.AppSidebarRight]: SidebarSlotContext;
  readonly [UiSlot.AppFloating]: SlotFacts;
  readonly [UiSlot.AppPane]: PaneSlotContext;
  readonly [UiSlot.ChatComposer]: ComposerSlotContext;
};

export type SlotPosition = { readonly index: number; readonly count: number };

export type When =
  | { readonly route?: string; readonly session_type?: string; readonly tool?: string }
  | { readonly all: readonly When[] }
  | { readonly any: readonly When[] }
  | { readonly not: When };

export type ContributionSource = "builtin" | "plugin";

export type Contribution<S extends UiSlot = UiSlot> = {
  readonly slot: S;
  readonly source?: ContributionSource;
  readonly replaceable?: boolean;
  readonly priority?: number;
  readonly hidden?: boolean;
  readonly replaces?: string;
  readonly after?: string;
  readonly place?: "start" | "end" | "options";
  readonly menu?: () => ReactNode;
  readonly key?: string;
  readonly id: string;
  readonly order: number;
  readonly when?: When;
  readonly contract?: number;
  readonly render: (ctx: SlotContexts[S], position: SlotPosition) => ReactNode;
  readonly defaultPosition?: { readonly x: number; readonly y: number };
  readonly width?: number;
  readonly label?: string;
  readonly panel?: () => ReactNode;
};

export type AnyContribution = Omit<Contribution, "render"> & { readonly render: (ctx: never, position: SlotPosition) => ReactNode };

export type SlotRegistry = {
  readonly register: <S extends UiSlot>(contribution: Contribution<S>) => () => void;
  readonly replaceOwner: (owner: string, contributions: readonly AnyContribution[]) => void;
  readonly list: <S extends UiSlot>(slot: S, facts: SlotFacts, key?: string) => readonly Contribution<S>[];
  readonly replaced: (slot: UiSlot, facts: SlotFacts, key?: string) => ReadonlySet<string>;
  readonly get: (id: string) => AnyContribution | undefined;
  readonly subscribe: (listener: () => void) => () => void;
  readonly version: () => number;
};

const ID = /^([a-z0-9_-]+)\/[a-z0-9_.-]+$/;

export const ownerOf = (id: string): string | null => ID.exec(id)?.[1] ?? null;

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

const cardinalityOf = (slot: UiSlot): "many" | "one" => (SLOT_CARDINALITY as Readonly<Record<string, "many" | "one">>)[slot] ?? "many";

function winnerOf(sorted: readonly AnyContribution[]): readonly AnyContribution[] {
  const builtin = sorted.find((entry) => entry.source !== "plugin");
  if (builtin !== undefined && builtin.replaceable !== true) {
    return [builtin];
  }
  const best = sorted.filter((entry) => entry.source === "plugin").reduce<AnyContribution | undefined>((top, entry) => (top === undefined || (entry.priority ?? 0) < (top.priority ?? 0) ? entry : top), undefined);
  const winner = best ?? builtin;
  return winner === undefined ? [] : [winner];
}

export const PROTECTED_BUILTINS: readonly string[] = ["app/approval", "app/send", "app/stop", "app/settings"];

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

  const replacedTargets = (slot: UiSlot, shown: readonly AnyContribution[]): ReadonlySet<string> => {
    const out = new Set<string>();
    for (const entry of shown) {
      const target = entry.replaces;
      if (entry.source !== "plugin" || target === undefined || PROTECTED_BUILTINS.includes(target)) {
        continue;
      }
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
