/**
 * Which clients are connected and looking, in memory on the server (EVENT_BUS_PLAN 3.6). A client reports when it changes and
 * as a heartbeat every 15 s; it is gone after 45 s of silence or when its socket closes. Not stored, not in the log.
 *
 * Each entry belongs to the authenticated person (bound on the first report of its client id). `typing` lasts 5 s after the last report that
 * said so. An in-process hub tells the watchers of a session who looks at it (`presence.watch`): single process, never on the bus.
 *
 * Lifecycle of a client entry (the events are the reports):
 *
 * | State   | Event                                    | Next                                 |
 * |---------|------------------------------------------|--------------------------------------|
 * | Absent  | report                                   | Idle (Typing when `typing: true`)    |
 * | Idle    | report                                   | Idle (refresh `at`)                  |
 * | Idle    | report with `typing: true`               | Typing (`typingUntil = now + 5 s`)   |
 * | Typing  | report with `typing: true`               | Typing (refresh)                     |
 * | Typing  | report `typing: false`, or 5 s unrefreshed | Idle                               |
 * | any     | 45 s without a report, or socket closed  | Absent                               |
 */

export const PRESENCE_TTL_MS = 45_000;
export const PRESENCE_HEARTBEAT_MS = 15_000;
export const PRESENCE_TYPING_MS = 5_000;

export type PresenceReport = {
  clientId: string;
  visible: boolean;
  focusedSessionId: string | null;
  /** The person is typing in the focused session (default false). Only the fact, never the text. */
  typing?: boolean;
};

export type PresenceClient = {
  clientId: string;
  /** The authenticated person that owns the client id. */
  personId: string;
  visible: boolean;
  focusedSessionId: string | null;
  /** The session the person is typing in, until `typingUntil`. */
  typingSessionId: string | null;
  /** The time of its last report, in ms. */
  at: number;
  typingUntil: number | null;
};

export type PresenceViewer = { personId: string; clientId: string; focused: boolean; typing: boolean };

/** A client id that another person already owns. The API maps it to a refusal. */
export class PresenceClientBound extends Error {
  constructor(readonly clientId: string) {
    super("client id is bound to another person");
    this.name = "PresenceClientBound";
  }
}

type OsRow = Pick<PresenceClient, "clientId" | "at" | "visible" | "focusedSessionId"> & { personId?: string };

/**
 * The client that shows the OS notice for `sessionId`: none when some client has that session focused (the person is
 * looking at it); else the visible client with the latest activity; else the latest one that reported; else none.
 * With `personId` only that person's clients count: another person looking at the session neither blocks nor receives the notice.
 */
export function chooseOsClient(all: readonly OsRow[], sessionId: string | null, personId?: string): string | null {
  const clients = personId === undefined ? all : all.filter((client) => client.personId === personId);
  if (sessionId !== null && clients.some((client) => client.focusedSessionId === sessionId)) {
    return null;
  }
  const latest = (list: readonly OsRow[]): OsRow | undefined => list.reduce<OsRow | undefined>((best, client) => (best === undefined || client.at > best.at ? client : best), undefined);
  return (latest(clients.filter((client) => client.visible)) ?? latest(clients))?.clientId ?? null;
}

export type PresenceListener = (viewers: PresenceViewer[]) => void;

export class Presence {
  private readonly byClient = new Map<string, PresenceClient>();
  private readonly listeners = new Map<string, Set<PresenceListener>>();
  /** The viewers last sent for a watched session, as a key: a heartbeat that changes nothing sends nothing. */
  private readonly sent = new Map<string, string>();
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly now: () => number = Date.now,
    private readonly ttlMs: number = PRESENCE_TTL_MS,
    private readonly typingMs: number = PRESENCE_TYPING_MS,
  ) {}

  /** A report of `personId`. Throws {@link PresenceClientBound} when another person owns the client id. */
  set(personId: string, report: PresenceReport): void {
    this.expire();
    const before = this.byClient.get(report.clientId);
    if (before !== undefined && before.personId !== personId) {
      throw new PresenceClientBound(report.clientId);
    }
    const at = this.now();
    const typing = report.typing === true && report.focusedSessionId !== null;
    const after: PresenceClient = {
      clientId: report.clientId,
      personId,
      visible: report.visible,
      focusedSessionId: report.focusedSessionId,
      typingSessionId: typing ? report.focusedSessionId : null,
      at,
      typingUntil: typing ? at + this.typingMs : null,
    };
    this.byClient.set(report.clientId, after);
    this.publish(before, after);
    this.schedule();
  }

  /** A closed socket. */
  remove(clientId: string): void {
    this.expire();
    const before = this.byClient.get(clientId);
    if (this.byClient.delete(clientId)) {
      this.publish(before, undefined);
    }
  }

  /** The clients that reported within the TTL. */
  clients(): PresenceClient[] {
    this.expire();
    return [...this.byClient.values()];
  }

  /** Some client (of `personId` when given) has `sessionId` focused. */
  focusedOn(sessionId: string | null, personId?: string): boolean {
    return sessionId !== null && this.clients().some((client) => client.focusedSessionId === sessionId && (personId === undefined || client.personId === personId));
  }

  /** The client that shows the OS notice (of `personId` when given), see {@link chooseOsClient}. */
  osClientFor(sessionId: string | null, personId?: string): string | null {
    return chooseOsClient(this.clients(), sessionId, personId);
  }

  /** Who looks at or types in `sessionId` now. */
  snapshot(sessionId: string): PresenceViewer[] {
    this.expire();
    return this.viewers(sessionId);
  }

  /** Calls `listener` with the whole viewer list of `sessionId` each time it changes. Returns the unsubscribe. */
  subscribe(sessionId: string, listener: PresenceListener): () => void {
    this.expire();
    let set = this.listeners.get(sessionId);
    if (set === undefined) {
      set = new Set();
      this.listeners.set(sessionId, set);
      this.sent.set(sessionId, JSON.stringify(this.viewers(sessionId)));
    }
    set.add(listener);
    this.schedule();
    return () => {
      const current = this.listeners.get(sessionId);
      if (current === undefined) return;
      current.delete(listener);
      if (current.size === 0) {
        this.listeners.delete(sessionId);
        this.sent.delete(sessionId);
        this.schedule();
      }
    };
  }

  /** Drops what expired and tells the watchers; the timer calls it, a test with an injected clock calls it by hand. */
  sweep(): void {
    this.expire();
    this.schedule();
  }

  private viewers(sessionId: string): PresenceViewer[] {
    const viewers: PresenceViewer[] = [];
    for (const client of this.byClient.values()) {
      const focused = client.focusedSessionId === sessionId;
      const typing = client.typingSessionId === sessionId;
      if (focused || typing) viewers.push({ personId: client.personId, clientId: client.clientId, focused, typing });
    }
    return viewers.sort((a, b) => (a.clientId < b.clientId ? -1 : a.clientId > b.clientId ? 1 : 0));
  }

  private expire(): void {
    const now = this.now();
    const changes: [PresenceClient, PresenceClient | undefined][] = [];
    for (const [id, client] of this.byClient) {
      if (client.at + this.ttlMs <= now) {
        this.byClient.delete(id);
        changes.push([client, undefined]);
      } else if (client.typingUntil !== null && client.typingUntil <= now) {
        const idle = { ...client, typingSessionId: null, typingUntil: null };
        this.byClient.set(id, idle);
        changes.push([client, idle]);
      }
    }
    for (const [before, after] of changes) {
      this.publish(before, after);
    }
  }

  /** Tells the watchers of the sessions an entry touched, when their viewer list differs from the last one sent. */
  private publish(before: PresenceClient | undefined, after: PresenceClient | undefined): void {
    const sessions = new Set<string>();
    for (const entry of [before, after]) {
      for (const id of [entry?.focusedSessionId, entry?.typingSessionId]) {
        if (typeof id === "string") sessions.add(id);
      }
    }
    for (const sessionId of sessions) {
      const set = this.listeners.get(sessionId);
      if (set === undefined) continue;
      const viewers = this.viewers(sessionId);
      const key = JSON.stringify(viewers);
      if (this.sent.get(sessionId) === key) continue;
      this.sent.set(sessionId, key);
      for (const listener of [...set]) listener(viewers);
    }
  }

  /** One unref'd timer at the next deadline, only while someone watches. */
  private schedule(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.listeners.size === 0 || this.byClient.size === 0) return;
    let next = Infinity;
    for (const client of this.byClient.values()) {
      next = Math.min(next, client.at + this.ttlMs, client.typingUntil ?? Infinity);
    }
    const timer = setTimeout(() => {
      this.timer = null;
      this.sweep();
    }, Math.max(next - this.now(), 0) + 1);
    timer.unref?.();
    this.timer = timer;
  }
}
