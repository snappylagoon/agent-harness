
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
import { NoticeDecision, type NoticeDecisionRecord } from "./Decision";
import { Inbox } from "./Inbox";
import { isEnabled, memoryPreferences, normalizePreferences, soundFor, soundWhenFocusedFor, type NotificationPreferences, type PreferencesStore } from "./Preferences";
import { Presence } from "./Presence";
import { COALESCED_KINDS, LOCAL_PERSON_ID, matchRules, NOTIFICATION_TOPICS, type NotificationRule, NOTIFICATION_RULES, type RecipientContext, resolveRecipients } from "./Rules";

export const NOTIFICATIONS_CONSUMER = "notifications";
export const NOTIFICATIONS_SOURCE = "host";
export const DEFAULT_COALESCE_MS = 5000;
export const RECENT_EVENT_IDS = 1000;

export type NotificationServiceOptions = {
  bus: Bus & { consumer: ConsumerFactory };
  repository: INotificationRepository;
  presence?: Presence;
  preferences?: PreferencesStore;
  channels?: readonly Channel[];
  rules?: readonly NotificationRule[];
  recipients?: RecipientContext;
  operator?: string;
  coalesceMs?: number;
  now?: () => number;
  consumer?: ConsumerOptions;
  tenant?: (sessionId: string | null) => Promise<string | null>;
  /** A sub-agent's finished turn has its own hook (`subagent_finished`), so it makes no `turn_finished` sound. */
  isSubagent?: (sessionId: string) => Promise<boolean>;
  onDecision?: (record: NoticeDecisionRecord) => void;
};

export const notificationIdOf = (eventId: string): string => `ntf_${eventId}`;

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
  private readonly onDecision: NotificationServiceOptions["onDecision"];
  private readonly isSubagent: NotificationServiceOptions["isSubagent"];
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
    this.onDecision = options.onDecision;
    this.isSubagent = options.isSubagent;
    this.inbox = new Inbox(this.repository, () => new Date(this.now()));
    this.channels = [...(options.channels ?? [])];
  }

  addChannel(channel: Channel): void {
    this.channels.push(channel);
  }

  async start(): Promise<ConsumerHandle> {
    this.handle ??= await this.bus.consumer(NOTIFICATIONS_CONSUMER, [...NOTIFICATION_TOPICS], (event) => this.handleEvent(event), {
      ...this.consumerOptions,
      onGap: (range) => {
        this.consumerOptions?.onGap?.(range);
        this.gapWork = this.reportGap(range).catch(() => {});
      },
    });
    return this.handle;
  }

  async gapReported(): Promise<void> {
    await this.gapWork;
  }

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

  async handleEvent(event: BusEvent): Promise<void> {
    const match = matchRules(event, this.rules);
    if (match === null) {
      return;
    }
    const id = notificationIdOf(event.id);
    if (this.handled.has(event.id) || (await this.repository.get(id)) !== null) {
      return;
    }
    const delivered: { personId: string; osOn: boolean; sound: HookSound; decision: NoticeDecision }[] = [];
    const inboxPeople: string[] = [];
    let extra: Channel[] = [];
    const decide = (decision: NoticeDecision, personId: string, more: Pick<NoticeDecisionRecord, "osClientId" | "soundClientId"> = {}): void => {
      try {
        this.onDecision?.({ decision, kind: match.kind, eventId: event.id, sessionId: match.sessionId, personId, ...more });
      } catch {
      }
    };
    const silent = match.kind === NotificationKind.TurnFinished && match.sessionId !== null && (await this.isSubagent?.(match.sessionId)) === true;
    for (const personId of await resolveRecipients(match, event, this.recipients)) {
      const focused = this.presence.focusedOn(match.sessionId, personId);
      const preferences = await this.getPreferences(personId);
      const sound = silent ? HookSound.Off : soundFor(preferences, match.kind);
      const soundWhenFocused = soundWhenFocusedFor(preferences, match.kind);
      if (focused && (sound === HookSound.Off || !soundWhenFocused)) {
        decide(NoticeDecision.SkippedFocused, personId);
        continue;
      }
      const enabled = (channel: string): boolean => isEnabled(preferences, match.kind, channel);
      const inboxOn = !focused && enabled(ChannelId.Inbox);
      const osOn = !focused && enabled(ChannelId.Os);
      const channels = focused ? [] : this.channels.filter((channel) => enabled(channel.id));
      if (!inboxOn && !osOn && sound === HookSound.Off && channels.length === 0) {
        decide(NoticeDecision.SkippedDisabled, personId);
        continue;
      }
      let repeat: NoticeDecision | null = null;
      if (inboxOn && (await this.repository.findUnseenFor(personId, match.kind, match.subject)) !== null) {
        repeat = NoticeDecision.SkippedUnseenDuplicate;
      } else if (!focused && COALESCED_KINDS.has(match.kind)) {
        const key = `${personId}|${match.kind}`;
        const startedAt = this.windows.get(key);
        const at = this.now();
        if (startedAt !== undefined && at - startedAt < this.coalesceMs) {
          repeat = NoticeDecision.SkippedCoalesced;
        } else {
          this.windows.set(key, at);
        }
      }
      // A repeat makes no second inbox entry, toast or webhook, but the person still hears it.
      if (repeat !== null) {
        if (sound === HookSound.Off) {
          decide(repeat, personId);
        } else {
          delivered.push({ personId, osOn: false, sound, decision: repeat });
        }
        continue;
      }
      if (inboxOn) {
        inboxPeople.push(personId);
      }
      extra = [...new Set([...extra, ...channels])];
      delivered.push({ personId, osOn, sound, decision: NoticeDecision.Delivered });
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
    for (const { personId, osOn, sound, decision } of delivered) {
      const osClientId = osOn ? this.presence.osClientFor(match.sessionId, personId) : null;
      const soundClientId = sound === HookSound.Off ? null : this.presence.soundClientFor(match.sessionId, personId);
      decide(decision, personId, { osClientId, soundClientId });
      await this.bus.publish({
        type: EventType.NotificationCreated,
        source: NOTIFICATIONS_SOURCE,
        subject: id,
        data: {
          notification_id: id, kind: match.kind, session_id: match.sessionId, recipient_id: personId,
          os_client_id: osClientId,
          ...(osOn && !inboxPeople.includes(personId) ? { title: notification.title } : {}),
          ...(sound === HookSound.Off || soundClientId === null ? {} : { sound, sound_client_id: soundClientId }),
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
