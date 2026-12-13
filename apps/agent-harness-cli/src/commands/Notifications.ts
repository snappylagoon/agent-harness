/**
 * `notifications list | seen | dismiss | settings`: the inbox of the host and its preferences (docs/EVENT_BUS.md, "Notifications"). A row is a kind, a fixed
 * title and a session id, never content. Needs the scopes notifications:read (list, settings) and notifications:write (seen, dismiss, settings --set).
 */
import { UsageError } from "../Args";
import { flag } from "../Command";
import type { Command } from "../Command";
import { orNone, renderTable } from "../Format";

const list: Command = {
  path: ["notifications", "list"],
  summary: "The inbox: unseen notifications of the sessions you can view (--all adds the seen ones), newest first, with the unseen count",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: [flag("all", "boolean", "Include the notifications already seen"), flag("limit", "number", "At most this many, 1 to 100 (default 100)", { value: "<n>" })],
  examples: ["agha notifications list", "agha notifications list --all --limit 20 --json"],
  async run(ctx) {
    const limit = ctx.flags.number("limit");
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 100)) {
      throw new UsageError("--limit is a whole number from 1 to 100");
    }
    const result = await ctx.client.notifications.list({ includeSeen: ctx.flags.bool("all"), ...(limit === undefined ? {} : { limit }) });
    ctx.print(result, () => `${orNone(renderTable(["id", "kind", "title", "session", "created", "seen"], result.items.map((n) => [n.id, n.kind, n.title, n.sessionId ?? "-", n.createdAt, n.seenAt ?? "-"])), result.items.length, "notifications")}\nunseen ${result.unseenCount}`);
  },
};

const seen: Command = {
  path: ["notifications", "seen"],
  summary: "Mark notifications seen: the ids given, or --all (every window clears its badge)",
  usage: "[id...]",
  min: 0,
  max: 500,
  client: true,
  flags: [flag("all", "boolean", "Mark every unseen notification")],
  examples: ["agha notifications seen ntf_1 ntf_2", "agha notifications seen --all"],
  async run(ctx) {
    const all = ctx.flags.bool("all");
    if (all === (ctx.args.length > 0)) {
      throw new UsageError("name the ids to mark, or say --all (not both, not neither)");
    }
    const result = await ctx.client.notifications.markSeen(all ? { all: true } : { ids: [...ctx.args] });
    ctx.print(result, () => `marked ${result.marked}`);
  },
};

const dismiss: Command = {
  path: ["notifications", "dismiss"],
  summary: "Dismiss notifications: they leave the inbox",
  usage: "<id...>",
  min: 1,
  max: 500,
  client: true,
  flags: [],
  examples: ["agha notifications dismiss ntf_1"],
  async run(ctx) {
    const result = await ctx.client.notifications.dismiss({ ids: [...ctx.args] });
    ctx.print(result, () => `dismissed ${result.dismissed}`);
  },
};

const KIND_CHANNEL = /^([a-z_]+)\.([a-z_]+)=(on|off)$/;

const settings: Command = {
  path: ["notifications", "settings"],
  summary: "Show the preferences per kind and channel; --set <kind>.<channel>=on|off (repeatable) changes them",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: [flag("set", "list", "e.g. turn_finished.os=off (channels: inbox, os, webhook)", { value: "<kind>.<channel>=on|off" })],
  examples: ["agha notifications settings", "agha notifications settings --set turn_finished.os=off --set turn_failed.inbox=on"],
  async run(ctx) {
    const changes = ctx.flags.list("set");
    let result: { preferences: Record<string, Record<string, boolean>> };
    if (changes.length === 0) {
      result = await ctx.client.notifications.settings.get({});
    } else {
      const preferences: Record<string, Record<string, boolean>> = {};
      for (const change of changes) {
        const match = KIND_CHANNEL.exec(change);
        if (match === null) {
          throw new UsageError(`--set ${change}: say <kind>.<channel>=on or =off`);
        }
        (preferences[match[1]!] ??= {})[match[2]!] = match[3] === "on";
      }
      result = await ctx.client.notifications.settings.set({ preferences });
    }
    ctx.print(result, () => renderTable(["kind", "channel", "on"], Object.entries(result.preferences).flatMap(([kind, channels]) => Object.entries(channels).map(([channel, on]) => [kind, channel, on ? "on" : "off"]))));
  },
};

export const NOTIFICATIONS_COMMANDS: readonly Command[] = [list, seen, dismiss, settings];
