import { connect } from "node:net";
import { MANAGED_SUPERVISOR_ENABLED } from "./SupervisorContract";

/** Local, private named-pipe exchange. The native server owns DACL, first-instance and remote-client rejection. */
export function exchangeSupervisorPipe(pipeName: string, message: string, timeoutMs: number): Promise<string> {
  if (!/^[a-zA-Z0-9-]{1,100}$/.test(pipeName) || Buffer.byteLength(message) > 1024 ||
    !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000) throw new Error("supervisor_invalid_transport_request");
  if (process.platform !== "win32") throw new Error("supervisor_windows_required");
  return new Promise((resolve, reject) => {
    const socket = connect(`\\\\.\\pipe\\${pipeName}`);
    let response = "";
    let received = false;
    const timer = setTimeout(() => { socket.destroy(); reject(new Error("STALE: supervisor_pipe")); }, timeoutMs);
    const finish = (error?: Error) => {
      clearTimeout(timer);
      socket.destroy();
      if (error) reject(new Error("supervisor_transport_failed")); else resolve(response.trim());
    };
    socket.once("connect", () => socket.write(`${message}\n`));
    socket.on("data", (bytes: Buffer) => {
      response += bytes.toString("utf8");
      if (Buffer.byteLength(response) > 4096) finish(new Error("oversized_response"));
      else if (response.includes("\n") && !received) { received = true; socket.write("ACK\n"); }
    });
    socket.once("error", (error) => finish(received ? undefined : error));
    socket.once("end", () => finish(received ? undefined : new Error("incomplete_response")));
  });
}

/**
 * S7 must install a stable native launcher outside candidate worktrees and remove competing
 * managed spawn paths before enabling this entrypoint. No unsupported fallback can spawn an engine.
 */
export function assertManagedSupervisorAvailable(): void {
  if (!MANAGED_SUPERVISOR_ENABLED) throw new Error("managed_supervisor_native_integration_unproven");
}
