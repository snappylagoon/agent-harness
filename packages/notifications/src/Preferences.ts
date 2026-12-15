/** Per kind and per channel preferences. Pure: the host injects the get and set of the stored setting. Everything is on by default. */

import { NotificationKind } from "@agent-harness/agent";
import type { INotificationRepository } from "@agent-harness/storage";
import { ChannelId } from "./Channel";

export type NotificationPreferences = Record<NotificationKind, Record<ChannelId, boolean>>;

/** Where the host keeps the settings, per person; `get` returns whatever was stored (or null), it is normalised here. */
export type PreferencesStore = {
  get(personId: string): Promise<unknown>;
  set(personId: string, preferences: NotificationPreferences): Promise<void>;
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

/** An in-memory store, for tests and for a host with no setting yet. `initial` is the default of every person with no value of their own. */
export function memoryPreferences(initial?: unknown): PreferencesStore {
  const byPerson = new Map<string, NotificationPreferences>();
  return {
    get: async (personId) => byPerson.get(personId) ?? initial ?? null,
    set: async (personId, next) => {
      byPerson.set(personId, next);
    },
  };
}

/**
 * The stored per-person preferences (`notification_preferences`). A person with no rows reads the `legacy` store (the single
 * setting of before there were people) as their default; the first `set` of a person writes all their rows.
 */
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
