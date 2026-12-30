import { CliName, cliRuntime, type CliRuntime } from "../availability/CliRuntime";
import type { HarnessModelRow } from "../availability/Descriptors";
import { AcpClient } from "./AcpClient";
import { OPENCODE_DIALECT } from "./OpenCodeDialect";
import { openCodeVariants, parseOpenCodeModels, selectOpenCodeModel } from "./OpenCodeSelection";

/** Only live ACP capabilities populate the picker; the descriptor intentionally has no fallback models. */
export async function discoverOpenCodeModels(runtime: CliRuntime = cliRuntime(CliName.OpenCode)): Promise<readonly HarnessModelRow[]> {
  if (runtime.command === null) return [];
  const client = AcpClient.start({
    dialect: OPENCODE_DIALECT, cwd: process.cwd(), command: runtime.command, env: runtime.env,
    handlers: {
      onUpdate: () => undefined,
      onTurnLost: () => undefined,
      onPermission: async () => ({ outcome: { outcome: "cancelled" } }),
    },
  });
  const timeout = setTimeout(() => { void client.close("OpenCode discovery timed out"); }, 20_000);
  try {
    await client.open();
    const models = parseOpenCodeModels(client.configOptions);
    const discovered: HarnessModelRow[] = [];
    for (const model of models) {
      await selectOpenCodeModel(client, model.id);
      // Some advertised models have no variant selector; keep their identity, without invented reasoning.
      let supportedEfforts: string[] = [];
      try { supportedEfforts = openCodeVariants(client.configOptions); } catch { /* dispatch reports the unsupported variant contract */ }
      discovered.push({ ...model, ...(supportedEfforts.length === 0 ? {} : {
        reasoning: { supportedEfforts, ...(supportedEfforts.includes("low") ? { defaultEffort: "low" } : {}) },
      }) });
    }
    return discovered;
  } finally {
    clearTimeout(timeout);
    await client.close("OpenCode discovery finished");
  }
}
