/**
 * The harnesses a deployment has: each by the name it reports itself as, and how to build one.
 *
 * Every harness already says what it is (`IAiHarness.name`, `IAiHarness.capabilities`). The registry is the list of those, so a
 * name that arrives as data (a session type's setting, an agent definition) is checked against what can actually run, and
 * turned into the harness, in one place. Nothing here knows a harness other than our own: each package registers its own
 * (the coding CLIs, Strands), and the composition root decides which of them a deployment has.
 *
 *     const registry = registerHarnesses(AiHarnessRegistry.default());      // internal, claude_code, pi
 *     registry.names();                                                      // [HARNESS_NAME, "claude_code", "pi"]
 *     const harness = registry.build("claude_code", { cwd: "/work", model: "bedrock-eu:..." });
 *
 * `internal` builds `null`: the agent runs its own graph, which is what it does when it is given no harness.
 *
 * A process that only dispatches turns (a session worker) knows a harness by name: `namedEntry` gives it the name and the
 * capabilities the session layer reads, and builds an `AiNamedHarness` that never runs, so a spec naming a harness installed
 * only where the turn runs is not refused "no harness" before it is dispatched.
 */

import type { AiHarnessCapabilities, IAiHarness } from "./Port";
import { AiSignalHarness } from "./Port";
import { INTERNAL_HARNESS_CAPABILITIES, INTERNAL_HARNESS_NAME } from "./Internal";
import type { AiHarnessSignal } from "./Signals";

/** Builds a harness from its options (a CLI's `cwd` and `model`, Strands' `scrubPii` ...); `null` is "the agent's own". */
export type AiHarnessFactory = (options: Readonly<Record<string, unknown>>) => IAiHarness | null;

export type AiHarnessEntry = {
  readonly name: string;
  readonly description: string;
  readonly capabilities: AiHarnessCapabilities;
  readonly build: AiHarnessFactory;
};

/**
 * A harness this process knows by name only: it runs where it is installed (a runtime). Its name and capabilities are
 * the real one's, for what the session layer reads of an agent; running it here is a mistake.
 */
export class AiNamedHarness extends AiSignalHarness {
  constructor(name: string, capabilities: AiHarnessCapabilities) {
    super();
    this.name = name;
    this.capabilities = capabilities;
  }

  // eslint-disable-next-line require-yield
  override async *signals(): AsyncGenerator<AiHarnessSignal, void, undefined> {
    throw new Error(`the harness '${this.name}' is known here by name only: its turns run where it is installed`);
  }
}

export function namedEntry(name: string, description: string, capabilities: AiHarnessCapabilities): AiHarnessEntry {
  return { name, description, capabilities, build: () => new AiNamedHarness(name, capabilities) };
}

export class AiHarnessRegistry {
  private readonly entries = new Map<string, AiHarnessEntry>();

  constructor(...entries: AiHarnessEntry[]) {
    for (const entry of entries) {
      this.register(entry);
    }
  }

  /** Our own harness alone: every deployment has it, and the others are registered by the packages that own them. */
  static default(): AiHarnessRegistry {
    return new AiHarnessRegistry({
      name: INTERNAL_HARNESS_NAME,
      description: "our own loop: the graph and its nodes",
      capabilities: INTERNAL_HARNESS_CAPABILITIES,
      build: () => null,
    });
  }

  /** Add a harness. A name is taken once: registering it again is a mistake, not a replacement. */
  register(entry: AiHarnessEntry): this {
    if (this.entries.has(entry.name)) {
      throw new Error(`the harness '${entry.name}' is already registered`);
    }
    this.entries.set(entry.name, entry);
    return this;
  }

  get(name: string): AiHarnessEntry | null {
    return this.entries.get(name) ?? null;
  }

  names(): string[] {
    return [...this.entries.keys()];
  }

  has(name: string): boolean {
    return this.entries.has(name);
  }

  /** The harness called `name`, or `null` for the agent's own graph. A name nobody registered is an error. */
  build(name: string, options: Readonly<Record<string, unknown>> = {}): IAiHarness | null {
    const entry = this.entries.get(name);
    if (entry === undefined) {
      throw new Error(`no harness '${name}': this deployment has ${this.names().join(", ")}`);
    }
    return entry.build(options);
  }
}
