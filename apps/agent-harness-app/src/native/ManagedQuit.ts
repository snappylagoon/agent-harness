import type { Connection } from "../connection/Connect";

type QuitState = { phase: "idle" } | { phase: "quitting"; pending: Promise<void> } | { phase: "closed" };

/** Install the shell request listener before startup can publish its desktop ACK. */
export async function connectWithManagedQuit(ports: {
  connect(): Promise<Connection>;
  listen(request: () => Promise<void>): Promise<() => void>;
  quit(): Promise<void>;
  beforeDispose(): void;
}): Promise<Connection> {
  const ready = Promise.withResolvers<Connection>();
  void ready.promise.catch(() => undefined);
  let state: QuitState = { phase: "idle" };
  let unlisten: (() => void) | undefined;
  const detach = () => { const stop = unlisten; unlisten = undefined; stop?.(); };
  const closeConnection = async () => { const connection = await ready.promise; ports.beforeDispose(); await connection.dispose(); };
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
    ready.resolve(connection);
    return { ...connection, dispose: async () => { try { await closeConnection(); } finally { detach(); } } };
  } catch (error) {
    ready.reject(error);
    detach();
    throw error;
  }
}
