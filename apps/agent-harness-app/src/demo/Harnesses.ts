import { HARNESS_IDS, HarnessAvailability, HarnessId } from "@agent-harness/core/Harnesses";
import type { MethodResult } from "@agent-harness/client-sdk";
import type { Script } from "@agent-harness/client-sdk/testing";

// The harnesses of the demo world (what `harnesses.status` does on a host, docs/HARNESSES.md): nothing is probed. The four harnesses show four of the five states
// (Claude Code ready, Codex signed out, Grok missing, Antigravity outdated); `refresh` only raises `probeId`, so a test sees that the host was asked again.

type Row = MethodResult<"harnesses.status">["harnesses"][number];
type Seed = Pick<Row, "name" | "state" | "version" | "minimumVersion" | "installHint" | "loginCommand" | "docsUrl">;

const SEEDS: Readonly<Record<HarnessId, Seed>> = {
  [HarnessId.ClaudeCode]: { name: "Claude Code", state: HarnessAvailability.Ready, version: "2.1.0", minimumVersion: "2.0.0", installHint: "npm install -g @anthropic-ai/claude-code", loginCommand: "claude auth login", docsUrl: "https://docs.claude.com/en/docs/claude-code" },
  [HarnessId.Codex]: { name: "Codex", state: HarnessAvailability.SignedOut, version: "0.100.0", minimumVersion: "0.100.0", installHint: "npm install -g @openai/codex", loginCommand: "codex login", docsUrl: "https://developers.openai.com/codex" },
  [HarnessId.Grok]: { name: "Grok", state: HarnessAvailability.Missing, version: null, minimumVersion: "0.1.0", installHint: "npm install -g @vibe-kit/grok-cli", loginCommand: "grok login", docsUrl: "https://x.ai" },
  [HarnessId.Antigravity]: { name: "Antigravity", state: HarnessAvailability.Outdated, version: "0.9.0", minimumVersion: "1.0.0", installHint: "Download Antigravity from its website", loginCommand: "antigravity login", docsUrl: "https://antigravity.google" },
};

type ModelsRow = MethodResult<"harnesses.models">["harnesses"][number];

/** The models the demo lists for a ready harness (what `harnesses.models` answers from the descriptors on a host); any other state lists none. */
const DEMO_MODELS: Readonly<Partial<Record<HarnessId, ModelsRow["models"]>>> = {
  [HarnessId.ClaudeCode]: [
    { id: "sonnet", name: "Sonnet", isDefault: true },
    { id: "opus", name: "Opus", isDefault: false },
    { id: "haiku", name: "Haiku", isDefault: false },
  ],
};

export function createHarnesses(): Script {
  let probeId = 1;
  return {
    "harnesses.models": (params) => {
      const p = (params ?? {}) as { refresh?: boolean; harnessId?: string };
      if (p.refresh === true) probeId += 1;
      const ids = HARNESS_IDS.filter((id) => p.harnessId === undefined || p.harnessId === id);
      return {
        harnesses: ids.map((id): ModelsRow => {
          const state = SEEDS[id].state;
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
          return {
            harnessId: id,
            ...seed,
            recordedVersion: seed.minimumVersion,
            canStart: seed.state === HarnessAvailability.Ready,
            canSignIn: seed.state === HarnessAvailability.SignedOut,
            canInstall: seed.state === HarnessAvailability.Missing || seed.state === HarnessAvailability.Outdated,
            probeId,
            probedAt: "2026-12-17T10:00:00.000Z",
          };
        }),
      };
    },
  };
}
