import { Service, definePlugin } from "@agent-harness/kernel";
import type { Context, IProvenanceRecord } from "@agent-harness/kernel";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

declare module "@deepseek-ai/cordis" {
  interface Context {
    /** Where the provenance of calls is kept: one file per turn. */
    traceArchive: TraceArchive;
  }
}

export const ArchiveOptionsSchema = z.strictObject({
  /** The folder the archive writes into (made if missing). It outlives the kernel: a rebooted kernel appends to it. */
  dir: z.string().min(1),
});
export type ArchiveOptions = z.input<typeof ArchiveOptionsSchema>;

/** The file that holds the provenance of one turn (`_unattributed` for a record that names no turn). */
export function provenanceFile(dir: string, turnId: string | undefined): string {
  return join(dir, "provenance", `${turnId ?? "_unattributed"}.jsonl`);
}

/** The provenance records archived for a turn, in the order they were recorded; none when the turn left none. */
export function readProvenance(dir: string, turnId: string): IProvenanceRecord[] {
  const file = provenanceFile(dir, turnId);
  if (!existsSync(file)) {
    return [];
  }
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as IProvenanceRecord);
}

/** The archive of a kernel: every `provenance/recorded` is appended, at once and synchronously, to the file of its turn. */
export class TraceArchive extends Service {
  /** How many records this mount archived. */
  archived = 0;

  constructor(
    ctx: Context,
    readonly dir: string,
  ) {
    super(ctx, "traceArchive");
    mkdirSync(join(dir, "provenance"), { recursive: true });
    ctx.on("provenance/recorded", (record) => {
      appendFileSync(provenanceFile(this.dir, record.turnId), `${JSON.stringify(record)}\n`);
      this.archived += 1;
    });
  }

  read(turnId: string): IProvenanceRecord[] {
    return readProvenance(this.dir, turnId);
  }
}

/**
 * Plugin `trace-archive`: the T0 trace archive's provenance half. Listeners of the kernel's `provenance/recorded` write what
 * each call was served by (plugin row, bundle hash, version) next to the session trace, so a trace can be explained later from
 * stored data alone, by a process that has never seen the plugins.
 */
export default definePlugin<ArchiveOptions>({
  name: "trace-archive",
  inject: ["provenance"],
  capabilities: [],
  apply(ctx, raw) {
    const options = ArchiveOptionsSchema.parse(raw);
    new TraceArchive(ctx, options.dir);
  },
});
