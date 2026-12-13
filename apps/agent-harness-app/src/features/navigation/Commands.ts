import { EventType, MemoryBus } from "@agent-harness/event-bus";
import type { Bus } from "@agent-harness/event-bus";

export const WorkspaceCommandKind = { Navigate: "navigate" } as const;
export type WorkspaceCommand = { readonly kind: "navigate"; readonly request_id: string; readonly path: string; readonly replace: boolean };

export function parseWorkspaceCommand(data: Record<string, unknown>): WorkspaceCommand | null {
  return data.kind === WorkspaceCommandKind.Navigate && typeof data.request_id === "string" && data.request_id.trim().length > 0 && typeof data.path === "string" && data.path.startsWith("/") && !data.path.startsWith("//") && typeof data.replace === "boolean"
    ? { kind: WorkspaceCommandKind.Navigate, request_id: data.request_id, path: data.path, replace: data.replace }
    : null;
}

/** App-local existing bus: live commands, bounded retention, no durable host publication/replay. */
export function createNavigationCommands(apply: (command: WorkspaceCommand) => void, bus: Bus = new MemoryBus({ retention: { maxEvents: 64 } })) {
  const abort = new AbortController();
  const seen = new Set<string>();
  const stream = bus.subscribe([EventType.UiWorkspaceNavigationRequested], { signal: abort.signal });
  let serial = 0;
  void (async () => {
    for await (const event of stream) {
      if (abort.signal.aborted || "kind" in event) continue;
      const command = parseWorkspaceCommand(event.data);
      if (command === null || seen.has(command.request_id)) continue;
      seen.add(command.request_id);
      if (seen.size > 64) seen.delete(seen.values().next().value!);
      apply(command);
    }
  })();
  return {
    request: (path: string, replace = false): void => { if (!abort.signal.aborted) void bus.publish({ type: EventType.UiWorkspaceNavigationRequested, source: "app", subject: null, data: { kind: WorkspaceCommandKind.Navigate, request_id: String(++serial), path, replace } }); },
    stop: (): void => abort.abort(),
  };
}
