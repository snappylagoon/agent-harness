import { CliHarness, type AiAgentContext, type AiCliPumpInput, type AsyncQueue, type CliHarnessOptions, type IAiHarnessServices } from "@agent-harness/agent/Authoring";
import { ClaudeCodeBinding } from "../bindings/ClaudeCode";
import { claudeLiveSteer } from "./LiveSteer";
import { applyTurnSettings, catalogueModelRefusal, isAppliedTurnSettings } from "../TurnSettings";

/** A name the CLI takes by itself (`sonnet`, `claude-sonnet-5`, `opus[1m]`), not a catalogue address (`provider:model`). */
const NATIVE_MODEL = /^[a-zA-Z0-9][\w./[\]-]{0,127}$/;
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

/** Claude Code on the person's own login takes the session's model and reasoning; a model route keeps the catalogue's. */
export class ClaudeCodeHarness extends CliHarness {
  constructor(config: CliHarnessOptions, binding: ClaudeCodeBinding = new ClaudeCodeBinding()) {
    super(binding, config);
    // Stdin stays open for steers until the CLI reports its result.
    this.options.liveInput = true;
  }

  protected override async pump(
    argv: readonly string[],
    env: Readonly<Record<string, string>>,
    prompt: string | null,
    inbox: AsyncQueue<unknown>,
    deadline: number | null,
    held: () => number,
    signal: AbortSignal,
    context: AiAgentContext,
    step: IAiHarnessServices,
    streaming?: AiCliPumpInput,
  ): Promise<void> {
    if (streaming === undefined) return super.pump(argv, env, prompt, inbox, deadline, held, signal, context, step);
    const steer = claudeLiveSteer(context, step, streaming);
    const watched = { put: (item: unknown) => { if (typeof item === "string") steer.read(item); inbox.put(item); } } as AsyncQueue<unknown>;
    try {
      await super.pump(argv, env, prompt, watched, deadline, held, signal, context, step, streaming);
    } finally {
      await steer.close();
    }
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
