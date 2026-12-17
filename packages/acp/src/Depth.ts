/**
 * The loop guard of `agha acp`: agha can start an ACP agent that is agha again (agha as a harness, agha acp as the agent).
 * The environment variable counts the `agha acp` processes above a process; the process that starts a child gives it depth + 1.
 * It lives here, in the package both sides import, so the host (`@agent-harness/acp-agent`) and the harness side (`@agent-harness/harnesses`) share one definition.
 */

/** The environment variable that counts how many `agha acp` processes sit above this one. */
export const ACP_DEPTH_ENV = "AGENT_HARNESS_ACP_DEPTH";

/** `agha acp` refuses to start when the depth in the environment is above this. */
export const ACP_MAX_DEPTH = 2;

/** The depth an environment carries; an unreadable value counts as 0. */
export function acpDepthOf(env: Readonly<Record<string, string | undefined>>): number {
  const depth = Number(env[ACP_DEPTH_ENV] ?? "0");
  return Number.isInteger(depth) && depth > 0 ? depth : 0;
}

/** The variable a child ACP process gets: the depth of the parent's environment plus 1. */
export function nextAcpDepthEnv(parentEnv: Readonly<Record<string, string | undefined>>): Record<string, string> {
  return { [ACP_DEPTH_ENV]: String(acpDepthOf(parentEnv) + 1) };
}
