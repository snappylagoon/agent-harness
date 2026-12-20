import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export class ConsentStore {
  private readonly addresses = new Set<string>();
  private readonly file: string | null;

  constructor(dataDir?: string) {
    this.file = dataDir === undefined ? null : join(dataDir, "speech", "consent.json");
    if (this.file !== null && existsSync(this.file)) {
      try {
        const parsed: unknown = JSON.parse(readFileSync(this.file, "utf8"));
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (typeof item === "string" && item !== "") {
              this.addresses.add(item);
            }
          }
        }
      } catch {
      }
    }
  }

  has(address: string): boolean {
    return this.addresses.has(address);
  }

  grant(address: string): void {
    if (!this.addresses.has(address)) {
      this.addresses.add(address);
      this.save();
    }
  }

  revoke(address: string): void {
    if (this.addresses.delete(address)) {
      this.save();
    }
  }

  private save(): void {
    if (this.file === null) {
      return;
    }
    mkdirSync(dirname(this.file), { recursive: true });
    const temp = `${this.file}.tmp`;
    writeFileSync(temp, JSON.stringify([...this.addresses].sort(), null, 2));
    renameSync(temp, this.file);
  }
}
