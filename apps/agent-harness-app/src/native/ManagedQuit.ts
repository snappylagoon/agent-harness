import type { Connection } from "../connection/Connect";
import { deferred } from "@agent-harness/core/Async";

type QuitState = { phase: "idle" } | { phase: "quitting"; pending: Promise<void> } | { phase: "closed" };
type Startup = { phase: "connected"; connection: Connection } | { phase: "failed"; error: unknown };

/** Install the shell request listener before startup can publish its desktop ACK. */
export async function connectWithManagedQuit(ports: {
  connect(): Promise<Connection>;
  listen(request: () => Promise<void>): Promise<() => void>;
  quit(): Promise<void>;
  beforeDispose(): void;
}): Promise<Connection> {
  const ready = deferred<Startup>();
  let state: QuitState = { phase: "idle" };
  let unlisten: (() => void) | undefined;
  const detach = () => { const stop = unlisten; unlisten = undefined; stop?.(); };
  const closeConnection = async () => { const startup = await ready.promise; if (startup.phase === "failed") throw startup.error; ports.beforeDispose(); await startup.connection.dispose(); };
  const request = (): Promise<void> => {
    if (state.phase === "quitting") return state.pending;
    if (state.phase === "closed") return Promise.resolve();
    const pending = closeConnection().then(() => ports.quit());
    state = { phase: "quitting", pending };
    void pending.then(() => { state = { phase: "closed" }; detach(); }, () => { state = { phase: "idle" }; });
    return pending;
  };
  unlisten = await ports.listen(request);
  try {
    const connection = await ports.connect();
    ready.resolve({ phase: "connected", connection });
    return { ...connection, dispose: async () => { try { await closeConnection(); } finally { detach(); } } };
  } catch (error) {
    ready.resolve({ phase: "failed", error });
    detach();
    throw error;
  }
}
