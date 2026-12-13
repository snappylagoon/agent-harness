/**
 * The Origin check of the WebSocket upgrade (docs/specs/DOCK_WORKSPACE_PLAN.md, 7). A browser sends the page's origin with the upgrade and a
 * WebSocket is not bound by CORS, so any page the person visits could otherwise open a socket to the loopback engine and (with a token it
 * has no way to know, but defence in depth) talk to it. Allowed: no Origin header at all (the CLI, the SDK, tests, a native client), the
 * page's own origin (the engine serves the web bundle), the app's origins, and the origins named for CORS (`AGENT_HARNESS_CORS_ORIGINS`).
 * Anything else is refused before the upgrade.
 */

/** The origins the desktop app's page sends: a Windows build (`http://tauri.localhost`, `https://tauri.localhost` with `useHttpsScheme`), macOS and Linux (`tauri://localhost`), dev (`http://localhost:1420`). */
export const APP_ORIGINS: readonly string[] = ["http://tauri.localhost", "https://tauri.localhost", "tauri://localhost", "http://localhost:1420"];

/** Whether an upgrade with this `Origin` may go on. `host` is the request's own `Host` header. */
export function originAllowed(origin: string | null, host: string | null, corsOrigins: readonly string[]): boolean {
  if (origin === null) {
    return true;
  }
  if (APP_ORIGINS.includes(origin) || corsOrigins.includes(origin)) {
    return true;
  }
  return host !== null && (origin === `http://${host}` || origin === `https://${host}`);
}
