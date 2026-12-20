
import { Client } from "pg";

import { eventChannel } from "@agent-harness/storage";

export const LISTENER_NAME = "ah_events_listener";

const FIRST_DELAY_MS = 250;
const MAX_DELAY_MS = 10_000;

function quoteIdent(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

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
