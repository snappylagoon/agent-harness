import { AiPermissionMode } from "@agent-harness/agent";
import type { SessionConfig } from "../records/Settings";

/**
 * A turn woken by a plugin reaction (docs/PLUGIN_DATA.md, "Reactions") runs unattended: nobody can answer, so it never asks. A client
 * may not make a run autonomous (`aiPermissionSettingsNarrowed`), so the host, and only the host, sets this metadata key on the
 * request it makes for a wake (`startTurn` of the host refuses it from a client). The value is the JSON `TrustedWake`: the exact
 * tools the binding fixed and the access level it fixed. The turn gets those tools and no other, and nothing in it is asked. The access is also the agent's own
 * `approvals.autoApprove` for that turn (`AgentForOptions.wake`), so a default agent does not refuse the request (`auto_approve_not_allowed`).
 */
export const TRUSTED_WAKE_METADATA = "trusted_wake";

export type TrustedWake = { readonly tools: readonly string[]; readonly access: "read" | "write" | "delete" };

export function trustedWakeOf(metadata: Readonly<Record<string, string>>): TrustedWake | null {
  const raw = metadata[TRUSTED_WAKE_METADATA];
  if (raw === undefined) {
    return null;
  }
  try {
    const value = JSON.parse(raw) as TrustedWake;
    return Array.isArray(value.tools) && value.tools.every((tool) => typeof tool === "string") ? value : null;
  } catch {
    return null;
  }
}

/** The config of a wake turn: autonomous, the tools offered are exactly the binding's (the others are not offered), the access ceiling is the binding's. */
export function withTrustedWake(config: SessionConfig, metadata: Readonly<Record<string, string>>): SessionConfig {
  const wake = trustedWakeOf(metadata);
  if (wake === null) {
    return config;
  }
  const agent = config.agent ?? {};
  return {
    ...config,
    agent: {
      ...agent,
      permissions: { ...agent.permissions, mode: AiPermissionMode.Autonomous, allow: [...wake.tools] },
      tools: { ...agent.tools, enabled: [...wake.tools] },
      approvals: { ...agent.approvals, autoApprove: wake.access },
    },
  } as SessionConfig;
}
