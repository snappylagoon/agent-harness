/**
 * The notification service: a durable consumer of the bus that turns events into notifications (EVENT_BUS_PLAN 3.6). It applies
 * the rules, resolves the recipients of the match, and for each person drops a repeat of their unseen `(kind, subject)` and a
 * burst of a coalesced kind, drops what their client is looking at, reads their preferences, delivers to each enabled channel
 * and publishes one `notification.created` per person (`recipient_id`; never a list). The notification fact row is written once
 * with a recipient row per person. Its id derives from the event id, so a replay after a lease takeover finds the row and does nothing.
 * Marking seen or dismissing is per person: it never changes another person's row.
 */

import { NotificationKind } from "@agent-harness/agent";
import { HookSound } from "@agent-harness/protocol/NotificationKinds";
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
import { isEnabled, memoryPreferences, normalizePreferences, soundFor, type NotificationPreferences, type PreferencesStore } from "./Preferences";
import { Presence } from "./Presence";
import { COALESCED_KINDS, LOCAL_PERSON_ID, matchRules, NOTIFICATION_TOPICS, type NotificationRule, NOTIFICATION_RULES, type RecipientContext, resolveRecipients } from "./Rules";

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
  /** How the rules find people (owner of a session, eligible approvers, issue participants). Absent: every notification is for the local person. */
  recipients?: RecipientContext;
  /** The person who gets the sessionless host notices (`events_lost`). Default the local person. */
  operator?: string;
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
  private readonly recipients: RecipientContext;
  private readonly operator: string;
  private readonly coalesceMs: number;
  private readonly now: () => number;
  private readonly consumerOptions: ConsumerOptions | undefined;
  private readonly tenant: NotificationServiceOptions["tenant"];
  /** The start of the coalescing window per `person|kind`. */
  private readonly windows = new Map<string, number>();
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
    this.recipients = options.recipients ?? {};
    this.operator = options.operator ?? LOCAL_PERSON_ID;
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
    const preferences = await this.getPreferences(this.operator);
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
    await this.inbox.addRecipients(id, [this.operator]);
    for (const channel of this.channels.filter((c) => isEnabled(preferences, kind, c.id))) {
      await channel.deliver(notification);
    }
    await this.bus.publish({
      type: EventType.NotificationCreated,
      source: NOTIFICATIONS_SOURCE,
      subject: id,
      data: { notification_id: id, kind, session_id: null, recipient_id: this.operator, os_client_id: null, ...(this.tenant === undefined ? {} : { tenant: await this.tenant(null) }) },
    });
  }

  async stop(): Promise<void> {
    await this.handle?.stop();
    this.handle = null;
  }

  async getPreferences(personId: string = LOCAL_PERSON_ID): Promise<NotificationPreferences> {
    return normalizePreferences(await this.preferences.get(personId));
  }

  async setPreferences(raw: unknown, personId: string = LOCAL_PERSON_ID): Promise<NotificationPreferences> {
    const next = normalizePreferences(raw);
    await this.preferences.set(personId, next);
    return next;
  }

  /** Marks that person's rows seen (null: all of theirs) and puts `notification.seen` (with their `recipient_id`) on the bus for each. */
  async markSeen(personId: string, ids: readonly string[] | null): Promise<NotificationRecord[]> {
    const changed = await this.inbox.markSeen(personId, ids);
    await this.publishSeen(personId, changed);
    return changed;
  }

  async dismiss(personId: string, id: string): Promise<NotificationRecord | null> {
    const row = await this.inbox.dismiss(personId, id);
    if (row !== null) {
      await this.publishSeen(personId, [row]);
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
    const delivered: { personId: string; osOn: boolean; sound: HookSound }[] = [];
    const inboxPeople: string[] = [];
    let extra: Channel[] = [];
    for (const personId of await resolveRecipients(match, event, this.recipients)) {
      if (this.presence.focusedOn(match.sessionId, personId)) {
        continue;
      }
      const preferences = await this.getPreferences(personId);
      const enabled = (channel: string): boolean => isEnabled(preferences, match.kind, channel);
      const inboxOn = enabled(ChannelId.Inbox);
      const osOn = enabled(ChannelId.Os);
      const sound = soundFor(preferences, match.kind);
      const channels = this.channels.filter((channel) => enabled(channel.id));
      if (!inboxOn && !osOn && sound === HookSound.Off && channels.length === 0) {
        continue;
      }
      if (inboxOn && (await this.repository.findUnseenFor(personId, match.kind, match.subject)) !== null) {
        continue;
      }
      if (COALESCED_KINDS.has(match.kind)) {
        const key = `${personId}|${match.kind}`;
        const startedAt = this.windows.get(key);
        const at = this.now();
        if (startedAt !== undefined && at - startedAt < this.coalesceMs) {
          continue;
        }
        this.windows.set(key, at);
      }
      if (inboxOn) {
        inboxPeople.push(personId);
      }
      extra = [...new Set([...extra, ...channels])]; // an extra channel (the webhook) gets the notification once, not per person
      delivered.push({ personId, osOn, sound });
    }
    if (delivered.length === 0) {
      return;
    }
    this.remember(event.id);
    const notification: Notification = { id, kind: match.kind, title: match.title, sessionId: match.sessionId, subject: match.subject, createdAt: new Date(this.now()) };
    if (inboxPeople.length > 0) {
      await this.inbox.deliver(notification);
      await this.inbox.addRecipients(id, inboxPeople);
    }
    for (const channel of extra) {
      await channel.deliver(notification);
    }
    const tenant = this.tenant === undefined ? undefined : (await this.tenant(match.sessionId)) ?? (typeof event.data["tenant"] === "string" ? event.data["tenant"] : null);
    for (const { personId, osOn, sound } of delivered) {
      const clientId = this.presence.osClientFor(match.sessionId, personId);
      await this.bus.publish({
        type: EventType.NotificationCreated,
        source: NOTIFICATIONS_SOURCE,
        subject: id,
        data: {
          notification_id: id, kind: match.kind, session_id: match.sessionId, recipient_id: personId,
          os_client_id: osOn ? clientId : null,
          ...(osOn && !inboxPeople.includes(personId) ? { title: notification.title } : {}),
          ...(sound === HookSound.Off || clientId === null ? {} : { sound, sound_client_id: clientId }),
          ...(tenant === undefined ? {} : { tenant }),
        },
      });
    }
  }

  private remember(eventId: string): void {
    this.handled.add(eventId);
    if (this.handled.size > RECENT_EVENT_IDS) {
      this.handled.delete(this.handled.values().next().value as string);
    }
  }

  private async publishSeen(personId: string, rows: readonly NotificationRecord[]): Promise<void> {
    for (const row of rows) {
      await this.bus.publish({
        type: EventType.NotificationSeen,
        source: NOTIFICATIONS_SOURCE,
        subject: row.id,
        data: { notification_id: row.id, kind: row.kind, session_id: row.sessionId, recipient_id: personId, ...(this.tenant === undefined ? {} : { tenant: await this.tenant(row.sessionId) }) },
      });
    }
  }
}
