import { AiResolvedTextSettingsSchema } from "@agent-harness/core/generation/Settings";
import type { AiResolvedTextSettings } from "@agent-harness/core/generation/Settings";
import { textInTextOut } from "@agent-harness/core/models/Capabilities";
import type { AiModelCapabilities } from "@agent-harness/core/models/Capabilities";


export function scriptedCapabilities(): AiModelCapabilities {
  return textInTextOut({ contextTokens: 200_000, outputTokens: 8_000, cachePoints: true });
}

export function scriptedReply<T>(script: readonly T[], at: number): T {
  const found = script[Math.min(at, script.length - 1)];
  if (found === undefined) {
    throw new Error("the script is empty");
  }
  return found;
}

export abstract class ScriptedModel {
  async capabilities(_address?: string): Promise<AiModelCapabilities> {
    return scriptedCapabilities();
  }

  async textSettings(address: string, values: Readonly<Record<string, unknown>> = {}): Promise<AiResolvedTextSettings> {
    return AiResolvedTextSettingsSchema.parse({ modelId: address, maxOutputTokens: 4096, ...values });
  }
}
