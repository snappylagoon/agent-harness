// The quick links of the Browser pane: which of the common dev-server ports answer on this machine. A scan runs when the pane mounts and on "Rescan",
// never in a loop. The probe is a `no-cors` fetch to `http://127.0.0.1:<port>/` (the CSP's `connect-src` allows that origin): a response of any kind
// means something listens; an error or the timeout means nothing does.

export const COMMON_DEV_PORTS: readonly number[] = [1420, 3000, 3001, 4173, 5173, 8000, 8080];
export const PROBE_TIMEOUT_MS = 600;

export type PortProbe = (port: number) => Promise<boolean>;

export const fetchProbe =
  (timeoutMs: number = PROBE_TIMEOUT_MS): PortProbe =>
  async (port) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      await fetch(`http://127.0.0.1:${port}/`, { mode: "no-cors", signal: controller.signal, cache: "no-store" });
      return true;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  };

/** The ports of `ports` that answer, in the order given; `exclude` (the sidecar's own port) is never probed. */
export async function detectLocalPorts(probe: PortProbe, ports: readonly number[] = COMMON_DEV_PORTS, exclude: readonly number[] = []): Promise<number[]> {
  const wanted = ports.filter((port) => !exclude.includes(port));
  const open = await Promise.all(wanted.map(async (port) => ((await probe(port).catch(() => false)) ? port : null)));
  return open.filter((port): port is number => port !== null);
}
