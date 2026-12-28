import { CliHarness, type CliHarnessOptions } from "@agent-harness/agent/harness/cli/Harness";
import { ClaudeCodeBinding } from "../bindings/ClaudeCode";
import { applyTurnSettings, catalogueModelRefusal, isAppliedTurnSettings } from "../TurnSettings";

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
    // An empty model is the CLI's own default. A name it cannot take (a catalogue address) is refused, not ignored.
    if (model !== "" && !NATIVE_MODEL.test(model)) return catalogueModelRefusal("Claude Code", model);
    const applied = applyTurnSettings({ label: "Claude Code", model: model === "" ? null : model, reportedModel: model === "" ? "claude-code" : model, values, efforts: { supportedEfforts: EFFORTS } });
    if (!isAppliedTurnSettings(applied)) return applied;
    if (applied.model !== null) this.options.model = applied.model;
    if (applied.effort !== null) this.options.effort = applied.effort;
    return applied.settings;
  }
}
