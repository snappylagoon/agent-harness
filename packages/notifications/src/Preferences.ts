
import { NotificationKind } from "@agent-harness/agent";
import type { INotificationRepository } from "@agent-harness/storage";
import { ChannelId } from "./Channel";
import { hasDefaultSound, HOOK_SOUND_CHANNELS, HookSound, playsSoundWhenFocused, selectedHookSound, SESSION_HOOK_NOTICES, SESSION_LIFECYCLE_NOTICES, SOUND_WHEN_FOCUSED_CHANNEL } from "@agent-harness/protocol/NotificationKinds";

type PreferenceChannel = ChannelId | Exclude<HookSound, typeof HookSound.Off> | typeof SOUND_WHEN_FOCUSED_CHANNEL;
export type NotificationPreferences = Record<NotificationKind, Record<PreferenceChannel, boolean>>;

export type PreferencesStore = {
  get(personId: string): Promise<unknown>;
  set(personId: string, preferences: NotificationPreferences): Promise<void>;
};

const KINDS = Object.values(NotificationKind);
const CHANNELS = [...Object.values(ChannelId), ...HOOK_SOUND_CHANNELS, SOUND_WHEN_FOCUSED_CHANNEL];
const lifecycle = new Set<NotificationKind>(SESSION_LIFECYCLE_NOTICES);
const hooks = new Set<NotificationKind>(SESSION_HOOK_NOTICES);

const heardWhileFocused = new Set<NotificationKind>([NotificationKind.TurnFinished, NotificationKind.TurnFailed, NotificationKind.QuestionWaiting, NotificationKind.ApprovalNeeded]);

export function defaultPreferences(): NotificationPreferences {
  return Object.fromEntries(KINDS.map((kind) => [kind, {
    [ChannelId.Inbox]: !lifecycle.has(kind),
    [ChannelId.Os]: !lifecycle.has(kind) || kind === NotificationKind.SubagentFinished,
    [ChannelId.Webhook]: !lifecycle.has(kind),
    [HookSound.Default]: hasDefaultSound(kind),
    [HookSound.Chime]: false,
    [HookSound.Bell]: false,
    [HookSound.Custom]: false,
    [SOUND_WHEN_FOCUSED_CHANNEL]: heardWhileFocused.has(kind),
  }])) as NotificationPreferences;
}

export function soundFor(preferences: NotificationPreferences, kind: NotificationKind): HookSound {
  if (!hooks.has(kind)) return HookSound.Off;
  return selectedHookSound(preferences[kind]);
}

export function soundWhenFocusedFor(preferences: NotificationPreferences, kind: NotificationKind): boolean {
  if (!hooks.has(kind)) return false;
  return playsSoundWhenFocused(preferences[kind]);
}

export function normalizePreferences(raw: unknown): NotificationPreferences {
  const result = defaultPreferences();
  if (typeof raw !== "object" || raw === null) {
    return result;
  }
  for (const kind of KINDS) {
    const row = (raw as Record<string, unknown>)[kind];
    if (typeof row !== "object" || row === null) {
      continue;
    }
    const stored = row as Record<string, unknown>;
    if (stored[ChannelId.Os] === false || HOOK_SOUND_CHANNELS.some((channel) => channel !== HookSound.Default && typeof stored[channel] === "boolean")) {
      result[kind][HookSound.Default] = false;
    }
    for (const channel of CHANNELS) {
      const value = stored[channel];
      if (typeof value === "boolean") {
        result[kind][channel] = value;
      }
    }
  }
  return result;
}

export const isEnabled = (preferences: NotificationPreferences, kind: NotificationKind, channel: string): boolean =>
  (preferences[kind] as Record<string, boolean>)[channel] ?? true;

export function memoryPreferences(initial?: unknown): PreferencesStore {
  const byPerson = new Map<string, NotificationPreferences>();
  return {
    get: async (personId) => byPerson.get(personId) ?? initial ?? null,
    set: async (personId, next) => {
      byPerson.set(personId, next);
    },
  };
}

export function repositoryPreferences(repository: Pick<INotificationRepository, "getPreferences" | "setPreferences">, legacy: PreferencesStore = memoryPreferences()): PreferencesStore {
  return {
    get: async (personId) => {
      const rows = await repository.getPreferences(personId);
      if (rows.length === 0) {
        return await legacy.get(personId);
      }
      const stored: Record<string, Record<string, boolean>> = {};
      for (const row of rows) {
        (stored[row.kind] ??= {})[row.channel] = row.enabled;
      }
      return stored;
    },
    set: async (personId, next) => {
      const rows = KINDS.flatMap((kind) => CHANNELS.map((channel) => ({ kind, channel, enabled: (next[kind] as Record<string, boolean>)[channel] ?? true })));
      await repository.setPreferences(personId, rows);
    },
  };
}
