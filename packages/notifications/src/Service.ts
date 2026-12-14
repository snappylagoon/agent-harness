/**
 * The notification service: a durable consumer of the bus that turns events into notifications (EVENT_BUS_PLAN 3.6). It applies
 * the rules, drops a repeat of an unseen `(kind, subject)` and a burst of a coalesced kind, drops what a client is looking
 * at, reads the preferences, delivers to each enabled channel once and publishes `notification.created`. The notification id
 * derives from the event id, so a replay after a lease takeover finds the row and does nothing.
 */

import { NotificationKind } from "@agent-harness/agent";
import {
  type Bus,
  type ConsumerFactory,
  type BusEvent,
  type ConsumerHandle,
  type ConsumerOptions,
  EventType,
  type GapRange,
} from "@agent-harness/event-bus";
import type { INotificationRepository, NotificationRecord } from "@agent-harness/storage";
import { type Channel, ChannelId, type Notification } from "./Channel";
import { Inbox } from "./Inbox";
import { isEnabled, memoryPreferences, normalizePreferences, type NotificationPreferences, type PreferencesStore } from "./Preferences";
import { Presence } from "./Presence";
import { COALESCED_KINDS, matchRules, NOTIFICATION_TOPICS, type NotificationRule, NOTIFICATION_RULES } from "./Rules";

export const NOTIFICATIONS_CONSUMER = "notifications";
export const NOTIFICATIONS_SOURCE = "host";
export const DEFAULT_COALESCE_MS = 5000;
/** How many handled event ids are remembered for an event that leaves no row (the inbox is off): a redelivery inside one process run. */
export const RECENT_EVENT_IDS = 1000;

export type NotificationServiceOptions = {
  bus: Bus & { consumer: ConsumerFactory };
  repository: INotificationRepository;
  presence?: Presence;
  preferences?: PreferencesStore;
  /** Extra channels (the webhook channel of E6); the inbox is built in. */
  channels?: readonly Channel[];
  rules?: readonly NotificationRule[];
  coalesceMs?: number;
  /** Injectable clock (ms). */
  now?: () => number;
  consumer?: ConsumerOptions;
  /** Resolve trusted resource provenance for notifications the service publishes. Unknown authority stays private. */
  tenant?: (sessionId: string | null) => Promise<string | null>;
};

export const notificationIdOf = (eventId: string): string => `ntf_${eventId}`;

/** The id of the `events_lost` notification of one gap: deterministic per consumer and first lost seq, so a restart does not repeat it. */
export const gapNotificationIdOf = (consumer: string, range: GapRange): string => `ntf_gap_${consumer}_${range.from}`;

export class NotificationService {
  readonly inbox: Inbox;
  readonly presence: Presence;
  private readonly bus: Bus & { consumer: ConsumerFactory };
  private readonly repository: INotificationRepository;
  private readonly preferences: PreferencesStore;
  private readonly channels: Channel[];
  private readonly rules: readonly NotificationRule[];
  private readonly coalesceMs: number;
  private readonly now: () => number;
  private readonly consumerOptions: ConsumerOptions | undefined;
  private readonly tenant: NotificationServiceOptions["tenant"];
  private readonly windows = new Map<NotificationKind, number>();
  private readonly handled = new Set<string>();
  private handle: ConsumerHandle | null = null;
  private gapWork: Promise<void> = Promise.resolve();

  constructor(options: NotificationServiceOptions) {
    this.bus = options.bus;
    this.repository = options.repository;
    this.now = options.now ?? Date.now;
    this.presence = options.presence ?? new Presence(this.now);
    this.preferences = options.preferences ?? memoryPreferences();
    this.rules = options.rules ?? NOTIFICATION_RULES;
    this.coalesceMs = options.coalesceMs ?? DEFAULT_COALESCE_MS;
    this.consumerOptions = options.consumer;
    this.tenant = options.tenant;
    this.inbox = new Inbox(this.repository, () => new Date(this.now()));
    this.channels = [...(options.channels ?? [])];
  }

  /** Registers an extra channel (webhook). */
  addChannel(channel: Channel): void {
    this.channels.push(channel);
  }

  async start(): Promise<ConsumerHandle> {
    this.handle ??= await this.bus.consumer(NOTIFICATIONS_CONSUMER, [...NOTIFICATION_TOPICS], (event) => this.handleEvent(event), {
      ...this.consumerOptions,
      onGap: (range) => {
        this.consumerOptions?.onGap?.(range);
        this.gapWork = this.reportGap(range).catch(() => {}); // the hook is synchronous: a failed report must not stop the consumer
      },
    });
    return this.handle;
  }

  /** Resolves when the last gap report has finished (tests wait on it). */
  async gapReported(): Promise<void> {
    await this.gapWork;
  }

  /** Events were lost to retention: one host-sourced `events_lost` row for the operator, the range in its subject. */
  private async reportGap(range: GapRange): Promise<void> {
    const lost = range.to - range.from + 1;
    const id = gapNotificationIdOf(NOTIFICATIONS_CONSUMER, range);
    if ((await this.repository.get(id)) !== null) {
      return;
    }
    const preferences = await this.getPreferences();
    const kind = NotificationKind.EventsLost;
    if (!isEnabled(preferences, kind, ChannelId.Inbox)) {
      return;
    }
    const notification: Notification = {
      id,
      kind,
      title: `${lost} events were lost while the host was off`,
      sessionId: null,
      subject: `${range.from}..${range.to}`,
      createdAt: new Date(this.now()),
    };
    await this.inbox.deliver(notification);
    for (const channel of this.channels.filter((c) => isEnabled(preferences, kind, c.id))) {
      await channel.deliver(notification);
    }
    await this.bus.publish({
      type: EventType.NotificationCreated,
      source: NOTIFICATIONS_SOURCE,
      subject: id,
      data: { notification_id: id, kind, session_id: null, os_client_id: null, ...(this.tenant === undefined ? {} : { tenant: await this.tenant(null) }) },
    });
  }

  async stop(): Promise<void> {
    await this.handle?.stop();
    this.handle = null;
  }

  async getPreferences(): Promise<NotificationPreferences> {
    return normalizePreferences(await this.preferences.get());
  }

  async setPreferences(raw: unknown): Promise<NotificationPreferences> {
    const next = normalizePreferences(raw);
    await this.preferences.set(next);
    return next;
  }

  /** Marks rows seen (null: all) and puts `notification.seen` on the bus for each, so every window clears its badge. */
  async markSeen(ids: readonly string[] | null): Promise<NotificationRecord[]> {
    const changed = await this.inbox.markSeen(ids);
    await this.publishSeen(changed);
    return changed;
  }

  async dismiss(id: string): Promise<NotificationRecord | null> {
    const row = await this.inbox.dismiss(id);
    if (row !== null) {
      await this.publishSeen([row]);
    }
    return row;
  }

  /** The handler of the consumer; public for a host that drives events itself. */
  async handleEvent(event: BusEvent): Promise<void> {
    const match = matchRules(event, this.rules);
    if (match === null) {
      return;
    }
    const id = notificationIdOf(event.id);
    if (this.handled.has(event.id) || (await this.repository.get(id)) !== null) {
      return; // a replay: the row is the durable proof, the set covers an event that left no row
    }
    if (this.presence.focusedOn(match.sessionId)) {
      return;
    }
    const preferences = await this.getPreferences();
    const enabled = (channel: string): boolean => isEnabled(preferences, match.kind, channel);
    const inboxOn = enabled(ChannelId.Inbox);
    const osOn = enabled(ChannelId.Os);
    const extra = this.channels.filter((channel) => enabled(channel.id));
    if (!inboxOn && !osOn && extra.length === 0) {
      return;
    }
    if (inboxOn && (await this.repository.findUnseen(match.kind, match.subject)) !== null) {
      return;
    }
    if (COALESCED_KINDS.has(match.kind)) {
      const startedAt = this.windows.get(match.kind);
      const at = this.now();
      if (startedAt !== undefined && at - startedAt < this.coalesceMs) {
        return;
      }
      this.windows.set(match.kind, at);
    }
    this.remember(event.id);
    const notification: Notification = { id, kind: match.kind, title: match.title, sessionId: match.sessionId, subject: match.subject, createdAt: new Date(this.now()) };
    if (inboxOn) {
      await this.inbox.deliver(notification);
    }
    for (const channel of extra) {
      await channel.deliver(notification);
    }
    await this.bus.publish({
      type: EventType.NotificationCreated,
      source: NOTIFICATIONS_SOURCE,
      subject: id,
      data: { notification_id: id, kind: match.kind, session_id: match.sessionId, os_client_id: osOn ? this.presence.osClientFor(match.sessionId) : null, ...(this.tenant === undefined ? {} : { tenant: await this.tenant(match.sessionId) }) },
    });
  }

  private remember(eventId: string): void {
    this.handled.add(eventId);
    if (this.handled.size > RECENT_EVENT_IDS) {
      this.handled.delete(this.handled.values().next().value as string);
    }
  }

  private async publishSeen(rows: readonly NotificationRecord[]): Promise<void> {
    for (const row of rows) {
      await this.bus.publish({
        type: EventType.NotificationSeen,
        source: NOTIFICATIONS_SOURCE,
        subject: row.id,
        data: { notification_id: row.id, kind: row.kind, session_id: row.sessionId, ...(this.tenant === undefined ? {} : { tenant: await this.tenant(row.sessionId) }) },
      });
    }
  }
}
