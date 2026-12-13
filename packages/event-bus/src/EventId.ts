/**
 * A fresh event id: 128 random bits as 32 hex characters. The bus is a base package the desktop app bundles, so it imports no engine package
 * (the agent, sessions and core indexes pull Node-only code into the browser build); `crypto.getRandomValues` is a web standard.
 */
export function newEventId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
