import { createHash } from "node:crypto";
import { closeSync, existsSync, fsyncSync, openSync, readFileSync, writeSync } from "node:fs";
import type { SupervisorReceipt } from "./SupervisorContract";
import { supervisorReceiptSchema } from "./SupervisorContract";

type JournalRow = { revision: number; previous: string; receipt: SupervisorReceipt; checksum: string };
const GENESIS = "0".repeat(64);
function checksum(value: Omit<JournalRow, "checksum">): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

/** The native lease must remain held for this object's entire lifetime. Torn/corrupt tails block all effects. */
export class SupervisorJournal {
  private rows: JournalRow[];
  private poisoned = false;
  constructor(private readonly path: string, private readonly assertRestricted: () => void) {
    assertRestricted();
    const text = existsSync(path) ? readFileSync(path, "utf8") : "";
    this.rows = [];
    if (text && !text.endsWith("\n")) throw new Error("supervisor_journal_torn");
    for (const line of text ? text.split("\n").slice(0, -1) : []) {
      try {
        const row = JSON.parse(line) as JournalRow;
        supervisorReceiptSchema.parse(row.receipt);
        const { checksum: actual, ...value } = row;
        if (row.revision !== this.rows.length + 1 || row.receipt.revision !== row.revision ||
          row.previous !== (this.rows.at(-1)?.checksum ?? GENESIS) || actual !== checksum(value)) throw new Error();
        this.rows.push(row);
      } catch { throw new Error("supervisor_journal_corrupt"); }
    }
  }
  get latest(): SupervisorReceipt | null { return structuredClone(this.rows.at(-1)?.receipt ?? null); }
  get history(): readonly SupervisorReceipt[] { return this.rows.map((row) => structuredClone(row.receipt)); }
  append(receipt: SupervisorReceipt): void {
    if (this.poisoned) throw new Error("supervisor_journal_write_uncertain");
    this.assertRestricted();
    receipt = supervisorReceiptSchema.parse(receipt);
    const value = { revision: this.rows.length + 1, previous: this.rows.at(-1)?.checksum ?? GENESIS, receipt };
    if (receipt.revision !== value.revision) throw new Error("supervisor_revision_mismatch");
    const row = { ...value, checksum: checksum(value) };
    const fd = openSync(this.path, "a", 0o600);
    try {
      const bytes = Buffer.from(`${JSON.stringify(row)}\n`);
      let offset = 0;
      while (offset < bytes.length) {
        const written = writeSync(fd, bytes, offset);
        if (written === 0) throw new Error("supervisor_journal_short_write");
        offset += written;
      }
      fsyncSync(fd);
    } catch (error) { this.poisoned = true; throw error; }
    finally { closeSync(fd); }
    this.rows.push(row);
  }
}
