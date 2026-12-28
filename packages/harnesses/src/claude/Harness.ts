import { CliHarness, type CliHarnessOptions } from "@agent-harness/agent/harness/cli/Harness";
import { AiCallErrorKind, AiErrorCode, AiResolvedTextSettingsSchema, aiCallError, aiReasoningEffortToStandard } from "@agent-harness/core";
import { adaptReasoningEffort } from "@agent-harness/core/ModelSelection";
import { ClaudeCodeBinding } from "../bindings/ClaudeCode";

/** A name the CLI takes by itself (`sonnet`, `claude-sonnet-5`, `opus[1m]`), not a catalogue address (`provider:model`). */
const NATIVE_MODEL = /^[a-zA-Z0-9][\w./[\]-]{0,127}$/;
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

/** Claude Code on the person's own login takes the session's model and reasoning; a model route keeps the catalogue's. */
export class ClaudeCodeHarness extends CliHarness {
  constructor(config: CliHarnessOptions, binding: ClaudeCodeBinding = new ClaudeCodeBinding()) {
    super(binding, config);
  }

  async textSettings(model: string, values: Readonly<Record<string, unknown>>) {
    if (this.address !== null) return null;
    delete this.options.model;
    delete this.options.effort;
    if (NATIVE_MODEL.test(model)) this.options.model = model;
    const result = AiResolvedTextSettingsSchema.safeParse({ modelId: model, maxOutputTokens: 8192, ...values });
    if (!result.success) {
      return aiCallError({ kind: AiCallErrorKind.Request, code: AiErrorCode.InvalidRequest, message: "Invalid Claude Code turn settings", retryable: false });
    }
    if (result.data.reasoning !== undefined) {
      const effort = adaptReasoningEffort(result.data.reasoning, { supportedEfforts: EFFORTS });
      if (effort !== undefined) this.options.effort = aiReasoningEffortToStandard(effort);
    }
    return result.data;
  }
}
