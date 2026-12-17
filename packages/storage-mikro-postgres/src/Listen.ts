/**
 * The event wake-up of a PostgreSQL store: one dedicated `pg` client (outside the pool, a pooled connection cannot keep a LISTEN)
 * listens on the event channel (`eventChannel`, the one `MikroEventLog.append` notifies). Each notification is a wake; a dead
 * connection is replaced with a growing delay, LISTEN is issued again, and one wake follows every reconnect to catch up on what
 * was missed meanwhile. It does not work through a pooler in transaction mode (PgBouncer): the notifications are lost there.
 */

import { Client } from "pg";

import { eventChannel } from "@agent-harness/storage/EventWake";

/** The `application_name` of the listener connection (a test or an operator finds it in `pg_stat_activity`). */
export const LISTENER_NAME = "ah_events_listener";

const FIRST_DELAY_MS = 250;
const MAX_DELAY_MS = 10_000;

function quoteIdent(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

/**
 * Starts listening. Resolves when the first LISTEN is in place; rejects when the connection or LISTEN cannot be made (the caller
 * polls instead). After that a lost connection is replaced in the background until the returned function stops it.
 */
export async function listenForEvents(
  url: string,
  schema: string | null,
  onWake: () => void,
  onState: (listening: boolean) => void = () => undefined,
): Promise<() => void> {
  const channel = eventChannel(schema);
  const connectionString = url.replace(/^postgresql:/i, "postgres:");
  let stopped = false;
  let current: Client | null = null;
  let retry: ReturnType<typeof setTimeout> | null = null;
  let delay = FIRST_DELAY_MS;

  const connect = async (): Promise<void> => {
    const client = new Client({ connectionString, application_name: LISTENER_NAME });
    // an error event with no listener would crash the process: the reconnect below handles it
    client.on("error", () => undefined);
    await client.connect();
    try {
      client.on("notification", (message) => {
        if (message.channel === channel) {
          onWake();
        }
      });
      await client.query(`listen ${quoteIdent(channel)}`);
    } catch (error) {
      await client.end().catch(() => undefined);
      throw error;
    }
    if (stopped) {
      await client.end().catch(() => undefined);
      return;
    }
    current = client;
    client.once("end", () => {
      if (current === client) {
        current = null;
        onState(false);
        scheduleReconnect();
      }
    });
  };

  const scheduleReconnect = (): void => {
    if (stopped || retry !== null) {
      return;
    }
    retry = setTimeout(() => {
      retry = null;
      connect().then(
        () => {
          delay = FIRST_DELAY_MS;
          if (!stopped) {
            onState(true);
            // what was appended while no connection listened
            onWake();
          }
        },
        () => {
          delay = Math.min(delay * 2, MAX_DELAY_MS);
          scheduleReconnect();
        },
      );
    }, delay);
  };

  await connect();
  onState(true);
  return () => {
    stopped = true;
    if (retry !== null) {
      clearTimeout(retry);
      retry = null;
    }
    const client = current;
    current = null;
    void client?.end().catch(() => undefined);
  };
}
