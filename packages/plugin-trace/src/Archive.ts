import { Service, definePlugin } from "@agent-harness/plugin-sdk";
import type { Context, IProvenanceRecord } from "@agent-harness/plugin-sdk";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

declare module "@deepseek-ai/cordis" {
  interface Context {
    traceArchive: TraceArchive;
  }
}

export const ArchiveOptionsSchema = z.strictObject({
  dir: z.string().min(1),
});
export type ArchiveOptions = z.input<typeof ArchiveOptionsSchema>;

export function provenanceFile(dir: string, turnId: string | undefined): string {
  return join(dir, "provenance", `${turnId ?? "_unattributed"}.jsonl`);
}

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

export class TraceArchive extends Service {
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

export default definePlugin<ArchiveOptions>({
  name: "trace-archive",
  inject: ["provenance"],
  capabilities: [],
  apply(ctx, raw) {
    const options = ArchiveOptionsSchema.parse(raw);
    new TraceArchive(ctx, options.dir);
  },
});
