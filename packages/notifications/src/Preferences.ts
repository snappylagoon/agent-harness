/** Per kind and per channel preferences. Pure: the host injects the get and set of the stored setting. Everything is on by default. */

import { NotificationKind } from "@agent-harness/agent";
import { ChannelId } from "./Channel";

export type NotificationPreferences = Record<NotificationKind, Record<ChannelId, boolean>>;

/** Where the host keeps the setting; `get` returns whatever was stored (or null), it is normalised here. */
export type PreferencesStore = {
  get(): Promise<unknown>;
  set(preferences: NotificationPreferences): Promise<void>;
};

const KINDS = Object.values(NotificationKind);
const CHANNELS = Object.values(ChannelId);

export function defaultPreferences(): NotificationPreferences {
  return Object.fromEntries(KINDS.map((kind) => [kind, Object.fromEntries(CHANNELS.map((channel) => [channel, true]))])) as NotificationPreferences;
}

/** A stored value laid over the defaults: unknown keys and non-boolean values are ignored. */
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
    for (const channel of CHANNELS) {
      const value = (row as Record<string, unknown>)[channel];
      if (typeof value === "boolean") {
        result[kind][channel] = value;
      }
    }
  }
  return result;
}

export const isEnabled = (preferences: NotificationPreferences, kind: NotificationKind, channel: string): boolean =>
  (preferences[kind] as Record<string, boolean>)[channel] ?? true;

/** An in-memory store, for tests and for a host with no setting yet. */
export function memoryPreferences(initial?: unknown): PreferencesStore {
  let value: unknown = initial ?? null;
  return {
    get: async () => value,
    set: async (next) => {
      value = next;
    },
  };
}
