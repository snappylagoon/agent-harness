import { STREAM_TICKET_TTL_SECONDS } from "@agent-harness/protocol";

import type { ApiCaller } from "./Auth";


export type StreamTicket = {
  readonly method: string;
  readonly params: Readonly<Record<string, unknown>>;
  readonly caller: ApiCaller;
  readonly token: string;
  readonly expiresAt: number;
};

export type StreamTickets = {
  issue(input: { method: string; params: Record<string, unknown>; caller: ApiCaller; token: string }): { ticket: string; expires_at: string };
  consume(ticket: string, method: string): StreamTicket | null;
};

export type StreamTicketOptions = { readonly now?: () => number; readonly ttlSeconds?: number; readonly maxTickets?: number };

const DEFAULT_MAX_TICKETS = 1024;

const randomTicket = (): string => {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return `st_${Buffer.from(bytes).toString("base64url")}`;
};

export function createStreamTickets(options: StreamTicketOptions = {}): StreamTickets {
  const now = options.now ?? Date.now;
  const ttl = (options.ttlSeconds ?? STREAM_TICKET_TTL_SECONDS) * 1000;
  const max = options.maxTickets ?? DEFAULT_MAX_TICKETS;
  const store = new Map<string, StreamTicket>();

  return {
    issue({ method, params, caller, token }) {
      const at = now();
      for (const [key, value] of store) {
        if (value.expiresAt <= at) store.delete(key);
      }
      while (store.size >= max) store.delete(store.keys().next().value as string);
      const { after: _after, ...bound } = params;
      const ticket = randomTicket();
      const expiresAt = at + ttl;
      store.set(ticket, { method, params: bound, caller, token, expiresAt });
      return { ticket, expires_at: new Date(expiresAt).toISOString() };
    },
    consume(ticket, method) {
      const found = store.get(ticket);
      if (found === undefined) return null;
      store.delete(ticket);
      return found.expiresAt > now() && found.method === method ? found : null;
    },
  };
}
