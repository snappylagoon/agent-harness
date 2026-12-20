import { Service } from "@deepseek-ai/cordis";
import type { Context } from "@deepseek-ai/cordis";

import type { RegistryKey } from "./Services";

export interface IProvenance {
  readonly registry: RegistryKey;
  readonly id: string;
  readonly plugin: string | null;
  readonly module?: string;
  readonly bundle?: string;
  readonly swaps?: number;
  readonly version?: string;
}

export interface IProvenanceSubject {
  readonly kind: string;
  readonly registry: RegistryKey;
  readonly id: string;
  readonly turnId?: string;
  readonly ref?: string;
}

export interface IProvenanceRecord extends IProvenance, Omit<IProvenanceSubject, "registry" | "id"> {
  readonly n: number;
  readonly boot: string;
  readonly at: string;
}

declare module "@deepseek-ai/cordis" {
  interface Context {
    provenance: ProvenanceService;
  }
  interface Events {
    "provenance/recorded"(record: IProvenanceRecord): void;
  }
}

export type PluginFacts = (row: string) => { readonly module?: string; readonly bundle?: string; readonly swaps?: number };

export class ProvenanceService extends Service {
  private count = 0;

  readonly boot = crypto.randomUUID().slice(0, 8);

  constructor(
    ctx: Context,
    private readonly facts: PluginFacts,
  ) {
    super(ctx, "provenance");
  }

  of(registry: RegistryKey, id: string): IProvenance {
    const source = this.ctx.get(registry) as { get(id: string): { version?: string } | undefined; list(): { id: string; owner?: string }[] } | undefined;
    const entry = source?.get(id);
    const owner = source?.list().find((row) => row.id === id)?.owner;
    if (entry === undefined || owner === undefined) {
      return { registry, id, plugin: null };
    }
    const facts = this.facts(owner);
    return {
      registry,
      id,
      plugin: owner,
      ...(facts.module === undefined ? {} : { module: facts.module }),
      ...(facts.bundle === undefined ? {} : { bundle: facts.bundle }),
      ...(facts.swaps === undefined ? {} : { swaps: facts.swaps }),
      ...(entry.version === undefined ? {} : { version: entry.version }),
    };
  }

  record(subject: IProvenanceSubject): IProvenanceRecord {
    const { kind, turnId, ref } = subject;
    const record: IProvenanceRecord = {
      ...this.of(subject.registry, subject.id),
      kind,
      ...(turnId === undefined ? {} : { turnId }),
      ...(ref === undefined ? {} : { ref }),
      n: (this.count += 1),
      boot: this.boot,
      at: (this.ctx.get("clock")?.now() ?? new Date()).toISOString(),
    };
    this.ctx.root.emit("provenance/recorded", record);
    return record;
  }
}
