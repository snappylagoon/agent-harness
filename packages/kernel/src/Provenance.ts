import { Service } from "@deepseek-ai/cordis";
import type { Context } from "@deepseek-ai/cordis";

import type { RegistryKey } from "./Services";

/** What the kernel knows of the plugin that provides a registry entry, at one moment. */
export interface IProvenance {
  /** The registry the entry is in (`tools`, `models`, `providers`, `harnesses`, `skills`, `prompts`, `commands`, `ui`, `agents`, `projectTypes`, `hooks`). */
  readonly registry: RegistryKey;
  /** The entry's id in that registry. */
  readonly id: string;
  /** The config row (plugin id) that registered it; `null` when the entry is not registered (its plugin was unmounted). */
  readonly plugin: string | null;
  /** The module the row mounts. */
  readonly module?: string;
  /** Hash of the bundle the plugin ran from at that moment (rows mounted from a file): changes with every swap. */
  readonly bundle?: string;
  /** Successful swaps of the plugin's code since it was mounted. */
  readonly swaps?: number;
  /** The entry's own `version`, when it states one. */
  readonly version?: string;
}

/** What a caller says it is about to use: which registry entry, and what for. */
export interface IProvenanceSubject {
  /** What is being called: `tool`, `model`, `provider`, `harness`, `skill`, `command`. */
  readonly kind: string;
  readonly registry: RegistryKey;
  readonly id: string;
  /** The turn the use belongs to. */
  readonly turnId?: string;
  /** The event or call it is about (an event id `<turnId>:<seq>`, a call id). */
  readonly ref?: string;
}

/** A provenance noted at call time and announced as `provenance/recorded`. */
export interface IProvenanceRecord extends IProvenance, Omit<IProvenanceSubject, "registry" | "id"> {
  /** Order of recording in this kernel, from 1. */
  readonly n: number;
  /** Which boot of the kernel noted it: a rebooted kernel (another process, another run) has another. */
  readonly boot: string;
  readonly at: string;
}

declare module "@deepseek-ai/cordis" {
  interface Context {
    /** Who provides what, at this moment: asked when a call is made, so a reload shows in the next record. */
    provenance: ProvenanceService;
  }
  interface Events {
    "provenance/recorded"(record: IProvenanceRecord): void;
  }
}

/** The facts of one plugin row, as the kernel holds them. */
export type PluginFacts = (row: string) => { readonly module?: string; readonly bundle?: string; readonly swaps?: number };

/**
 * Provenance of what is called: the kernel resolves the registry entry to its plugin row and that row's running bundle at the
 * moment of the call, and announces it. A tool, a model, a harness is never guessed from names afterwards: whoever makes the
 * call asks here (`record`), and an archive listens to `provenance/recorded`.
 */
export class ProvenanceService extends Service {
  private count = 0;

  /** Names this boot of the kernel in every record it makes. */
  readonly boot = crypto.randomUUID().slice(0, 8);

  constructor(
    ctx: Context,
    private readonly facts: PluginFacts,
  ) {
    super(ctx, "provenance");
  }

  /** Who provides `id` of `registry` now. An id that is not registered has `plugin: null`. */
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

  /** Resolve `subject` now, announce it as `provenance/recorded`, and return it. */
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
