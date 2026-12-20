
export const ACP_DEPTH_ENV = "AGENT_HARNESS_ACP_DEPTH";

export const ACP_MAX_DEPTH = 2;

export function acpDepthOf(env: Readonly<Record<string, string | undefined>>): number {
  const depth = Number(env[ACP_DEPTH_ENV] ?? "0");
  return Number.isInteger(depth) && depth > 0 ? depth : 0;
}

export function nextAcpDepthEnv(parentEnv: Readonly<Record<string, string | undefined>>): Record<string, string> {
  return { [ACP_DEPTH_ENV]: String(acpDepthOf(parentEnv) + 1) };
}
