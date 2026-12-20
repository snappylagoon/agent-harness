
export const DEV_PORT_VARIABLE = "AGENT_HARNESS_DEV_PORT";
export const DEFAULT_DEV_PORT = 1420;

export function devPort(env: Record<string, string | undefined>): number {
  const raw = env[DEV_PORT_VARIABLE];
  if (raw === undefined || raw === "") return DEFAULT_DEV_PORT;
  const port = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${DEV_PORT_VARIABLE} must be an integer from 1 to 65535, got "${raw}"`);
  }
  return port;
}

export function tauriDevOverlay(port: number): { build: { devUrl: string }; app: { security: { devCsp: string } } } {
  const origin = `localhost:${port}`;
  return {
    build: { devUrl: `http://${origin}` },
    app: {
      security: {
        devCsp: `default-src 'self'; script-src 'self' 'unsafe-inline' agh-ui: http://agh-ui.localhost; style-src 'self' 'unsafe-inline' agh-ui: http://agh-ui.localhost; img-src 'self' data: blob:; frame-src http://127.0.0.1:* http://localhost:* blob:; connect-src 'self' ipc: http://ipc.localhost http://127.0.0.1:* ws://127.0.0.1:* http://${origin} ws://${origin}`,
      },
    },
  };
}
