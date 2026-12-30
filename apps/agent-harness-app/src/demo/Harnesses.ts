import { EventType } from "@agent-harness/event-bus";
import { HARNESS_IDS, HarnessAvailability, HarnessId } from "@agent-harness/core/Harnesses";
import { fail } from "@agent-harness/client-sdk/testing";
import { WireErrorCode } from "@agent-harness/client-sdk";
import type { MethodResult } from "@agent-harness/client-sdk";
import type { Script } from "@agent-harness/client-sdk/testing";

// The harnesses of the demo world (what `harnesses.status` does on a host, docs/HARNESSES.md): nothing is probed. Five harnesses show four distinct states
// (Claude Code ready, Codex signed out, Grok and OpenCode missing, Antigravity outdated); `refresh` only raises `probeId`, so a test sees that the host was asked again.

type Row = MethodResult<"harnesses.status">["harnesses"][number];
type Seed = Pick<Row, "name" | "state" | "version" | "minimumVersion" | "installHint" | "installCommand" | "loginCommand" | "docsUrl">;

const SEEDS: Readonly<Record<HarnessId, Seed>> = {
  [HarnessId.ClaudeCode]: { name: "Claude Code", state: HarnessAvailability.Ready, version: "2.1.0", minimumVersion: "2.0.0", installHint: "npm install -g @anthropic-ai/claude-code", installCommand: "npm install -g @anthropic-ai/claude-code", loginCommand: "claude auth login", docsUrl: "https://docs.claude.com/en/docs/claude-code" },
  [HarnessId.Codex]: { name: "Codex", state: HarnessAvailability.SignedOut, version: "0.100.0", minimumVersion: "0.100.0", installHint: "npm install -g @openai/codex", installCommand: "npm install -g @openai/codex", loginCommand: "codex login", docsUrl: "https://developers.openai.com/codex" },
  [HarnessId.Grok]: { name: "Grok", state: HarnessAvailability.Missing, version: null, minimumVersion: "0.1.0", installHint: "npm install -g @vibe-kit/grok-cli", installCommand: "npm install -g @vibe-kit/grok-cli", loginCommand: "grok login", docsUrl: "https://x.ai" },
  [HarnessId.Antigravity]: { name: "Antigravity", state: HarnessAvailability.Outdated, version: "0.9.0", minimumVersion: "1.0.0", installHint: "Download Antigravity from its website", installCommand: "", loginCommand: "", docsUrl: "https://antigravity.google" },
  [HarnessId.OpenCode]: { name: "OpenCode", state: HarnessAvailability.Missing, version: null, minimumVersion: "1.19.6", installHint: "Install OpenCode from opencode.ai/docs", installCommand: "", loginCommand: "opencode auth login", docsUrl: "https://opencode.ai/docs/" },
};

type ModelsRow = MethodResult<"harnesses.models">["harnesses"][number];

const demoLimit = (modelId: string, field: string, value: number) => ({
  value,
  source: { kind: "descriptor" as const, field, modelId, retrievedAt: "2026-12-20T00:00:00.000Z", scope: "installed_model" as const, harnessVersion: "2.1.0" },
});
const demoLimits = (modelId: string) => ({
  contextTokens: demoLimit(modelId, "max_context_tokens", 1000000),
  maxPromptTokens: demoLimit(modelId, "max_prompt_tokens", 1000000),
  maxOutputTokens: demoLimit(modelId, "max_output_tokens", 128000),
});

/** The models the demo lists for a ready harness (what `harnesses.models` answers from the descriptors on a host); any other state lists none. */
const DEMO_MODELS: Readonly<Partial<Record<HarnessId, ModelsRow["models"]>>> = {
  [HarnessId.ClaudeCode]: [
    { id: "sonnet", name: "Sonnet", isDefault: true, limits: demoLimits("sonnet") },
    { id: "opus", name: "Opus", isDefault: false, limits: demoLimits("opus") },
    { id: "haiku", name: "Haiku", isDefault: false, limits: demoLimits("haiku") },
  ],
};

/** What the demo harnesses need from the world: a terminal to show, and the bus. */
export type HarnessesDeps = {
  readonly openTerminal: () => { readonly id: string };
  readonly publish: (type: string, subject: string | null, data: Record<string, unknown>) => void;
};

export function createHarnesses(deps: HarnessesDeps): Script {
  let probeId = 1;
  const states = new Map<HarnessId, string>();
  const stateOf = (id: HarnessId): string => states.get(id) ?? SEEDS[id].state;
  return {
    "harnesses.models": (params) => {
      const p = (params ?? {}) as { refresh?: boolean; harnessId?: string };
      if (p.refresh === true) probeId += 1;
      const ids = HARNESS_IDS.filter((id) => p.harnessId === undefined || p.harnessId === id);
      return {
        harnesses: ids.map((id): ModelsRow => {
          const state = stateOf(id) as ModelsRow["state"];
          return { harnessId: id, state, source: "descriptor", probeId, models: state === HarnessAvailability.Ready ? [...(DEMO_MODELS[id] ?? [])] : [] };
        }),
      };
    },
    "harnesses.status": (params) => {
      const p = (params ?? {}) as { refresh?: boolean; harnessId?: string };
      if (p.refresh === true) probeId += 1;
      const ids = HARNESS_IDS.filter((id) => p.harnessId === undefined || p.harnessId === id);
      return {
        harnesses: ids.map((id): Row => {
          const seed = SEEDS[id];
          const state = stateOf(id);
          return {
            harnessId: id,
            ...seed,
            state: state as Row["state"],
            recordedVersion: seed.minimumVersion,
            canStart: state === HarnessAvailability.Ready,
            canSignIn: state === HarnessAvailability.SignedOut,
            canInstall: state === HarnessAvailability.Missing || state === HarnessAvailability.Outdated,
            probeId,
            probedAt: "2026-12-17T10:00:00.000Z",
          };
        }),
      };
    },
    "harnesses.sign_in": (params) => {
      const id = String((params as { harnessId: string }).harnessId) as HarnessId;
      const seed = SEEDS[id];
      if (seed === undefined) throw fail(WireErrorCode.InvalidParams, `No harness ${id}`);
      if (stateOf(id) !== HarnessAvailability.SignedOut) throw fail("harness_not_signed_out", `${seed.name} is not signed out`);
      const terminal = deps.openTerminal();
      // The demo login ends at once: the harness becomes ready and the host tells the list.
      states.set(id, HarnessAvailability.Ready);
      probeId += 1;
      deps.publish(EventType.HarnessAvailabilityChanged, id, { harness_id: id, state: HarnessAvailability.Ready, previous_state: HarnessAvailability.SignedOut, probe_id: probeId });
      return { harnessId: id, terminalId: terminal.id, command: seed.loginCommand };
    },
    "harnesses.install": (params) => {
      const id = String((params as { harnessId: string }).harnessId) as HarnessId;
      const seed = SEEDS[id];
      if (seed === undefined) throw fail(WireErrorCode.InvalidParams, `No harness ${id}`);
      if (seed.installCommand === "") throw fail("harness_no_install_command", `${seed.name} has no CLI install command`);
      const current = stateOf(id);
      if (current !== HarnessAvailability.Missing && current !== HarnessAvailability.Outdated) {
        throw fail("harness_not_installable", `${seed.name} is not missing or outdated`);
      }
      const terminal = deps.openTerminal();
      states.set(id, HarnessAvailability.SignedOut);
      probeId += 1;
      deps.publish(EventType.HarnessAvailabilityChanged, id, { harness_id: id, state: HarnessAvailability.SignedOut, previous_state: current, probe_id: probeId });
      return { harnessId: id, terminalId: terminal.id, command: seed.installCommand };
    },
  };
}
