
import type { AiHarnessCapabilities, IAiHarness } from "./Port";
import { AiSignalHarness } from "./Port";
import { INTERNAL_HARNESS_CAPABILITIES, INTERNAL_HARNESS_NAME } from "./Internal";
import type { AiHarnessSignal } from "./Signals";

export type AiHarnessFactory = (options: Readonly<Record<string, unknown>>) => IAiHarness | null;

export type AiHarnessEntry = {
  readonly name: string;
  readonly description: string;
  readonly capabilities: AiHarnessCapabilities;
  readonly build: AiHarnessFactory;
};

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

  static default(): AiHarnessRegistry {
    return new AiHarnessRegistry({
      name: INTERNAL_HARNESS_NAME,
      description: "our own loop: the graph and its nodes",
      capabilities: INTERNAL_HARNESS_CAPABILITIES,
      build: () => null,
    });
  }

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

  build(name: string, options: Readonly<Record<string, unknown>> = {}): IAiHarness | null {
    const entry = this.entries.get(name);
    if (entry === undefined) {
      throw new Error(`no harness '${name}': this deployment has ${this.names().join(", ")}`);
    }
    return entry.build(options);
  }
}
