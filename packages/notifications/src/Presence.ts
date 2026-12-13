/**
 * Which clients are connected and looking, in memory on the server (EVENT_BUS_PLAN 3.6). A client reports when it changes and
 * as a heartbeat every 15 s; it is gone after 45 s of silence or when its socket closes. Not stored, not in the log.
 */

export const PRESENCE_TTL_MS = 45_000;
export const PRESENCE_HEARTBEAT_MS = 15_000;

export type PresenceReport = {
  clientId: string;
  visible: boolean;
  focusedSessionId: string | null;
};

export type PresenceClient = PresenceReport & {
  /** The time of its last report, in ms. */
  at: number;
};

/**
 * The client that shows the OS notice for `sessionId`: none when some client has that session focused (the person is
 * looking at it); else the visible client with the latest activity; else the latest one that reported; else none.
 */
export function chooseOsClient(clients: readonly PresenceClient[], sessionId: string | null): string | null {
  if (sessionId !== null && clients.some((client) => client.focusedSessionId === sessionId)) {
    return null;
  }
  const latest = (list: readonly PresenceClient[]): PresenceClient | undefined => list.reduce<PresenceClient | undefined>((best, client) => (best === undefined || client.at > best.at ? client : best), undefined);
  return (latest(clients.filter((client) => client.visible)) ?? latest(clients))?.clientId ?? null;
}

export class Presence {
  private readonly byClient = new Map<string, PresenceClient>();

  constructor(
    private readonly now: () => number = Date.now,
    private readonly ttlMs: number = PRESENCE_TTL_MS,
  ) {}

  set(report: PresenceReport): void {
    this.byClient.set(report.clientId, { ...report, at: this.now() });
  }

  /** A closed socket. */
  remove(clientId: string): void {
    this.byClient.delete(clientId);
  }

  /** The clients that reported within the TTL. */
  clients(): PresenceClient[] {
    const cutoff = this.now() - this.ttlMs;
    for (const [id, client] of this.byClient) {
      if (client.at <= cutoff) {
        this.byClient.delete(id);
      }
    }
    return [...this.byClient.values()];
  }

  focusedOn(sessionId: string | null): boolean {
    return sessionId !== null && this.clients().some((client) => client.focusedSessionId === sessionId);
  }

  osClientFor(sessionId: string | null): string | null {
    return chooseOsClient(this.clients(), sessionId);
  }
}
