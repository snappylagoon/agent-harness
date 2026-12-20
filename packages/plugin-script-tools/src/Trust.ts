import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { ToolScope } from "./Scopes";


export const TrustVerdict = { trusted: "trusted", needsApproval: "needs_approval" } as const;
export type TrustVerdict = (typeof TrustVerdict)[keyof typeof TrustVerdict];

const USER_KEY = "user";

export class ToolTrust {
  private readonly file: string;

  public constructor(file: string) {
    this.file = resolve(file);
  }

  private read(): Record<string, string> {
    try {
      if (!existsSync(this.file)) {
        return {};
      }
      const data: unknown = JSON.parse(readFileSync(this.file, "utf8"));
      if (typeof data !== "object" || data === null || Array.isArray(data)) {
        return {};
      }
      const out: Record<string, string> = {};
      for (const [key, value] of Object.entries(data)) {
        if (typeof value === "string") {
          out[key] = value;
        }
      }
      return out;
    } catch {
      return {};
    }
  }

  private write(records: Record<string, string>): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const temp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify(records, null, 2));
    renameSync(temp, this.file);
  }

  private static key(scope: ToolScope, projectRoot: string | null, name: string): string {
    return scope === ToolScope.user || projectRoot === null ? `${USER_KEY}\n${name}` : `${resolve(projectRoot)}\n${name}`;
  }

  public trustOf(scope: ToolScope, projectRoot: string | null, name: string, hash: string): TrustVerdict {
    return this.read()[ToolTrust.key(scope, projectRoot, name)] === hash ? TrustVerdict.trusted : TrustVerdict.needsApproval;
  }

  public approve(scope: ToolScope, projectRoot: string | null, name: string, hash: string): void {
    const records = this.read();
    records[ToolTrust.key(scope, projectRoot, name)] = hash;
    this.write(records);
  }

  public recordCreated(scope: ToolScope, name: string, hash: string): void {
    if (scope === ToolScope.user) {
      this.approve(scope, null, name, hash);
    }
  }

  public revoke(scope: ToolScope, projectRoot: string | null, name: string): void {
    const records = this.read();
    const key = ToolTrust.key(scope, projectRoot, name);
    if (key in records) {
      delete records[key];
      this.write(records);
    }
  }
}
