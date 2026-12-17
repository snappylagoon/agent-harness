import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { ToolScope } from "./Scopes";

/**
 * Per-machine trust of script tools, in `<data dir>/tool-trust.json` (the path is a plain option). A user-scope tool is trusted by its creation
 * (`recordCreated`). A project-scope tool comes with the project and is untrusted on a new machine: the first run and each changed hash need approval.
 * Trust is keyed by project root plus tool name, so two projects with one tool name do not share it. A missing or corrupt file reads as empty.
 */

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

  /** `trusted` when the hash is the one recorded for this tool. */
  public trustOf(scope: ToolScope, projectRoot: string | null, name: string, hash: string): TrustVerdict {
    return this.read()[ToolTrust.key(scope, projectRoot, name)] === hash ? TrustVerdict.trusted : TrustVerdict.needsApproval;
  }

  /** The owner approves this hash of a tool (any scope). */
  public approve(scope: ToolScope, projectRoot: string | null, name: string, hash: string): void {
    const records = this.read();
    records[ToolTrust.key(scope, projectRoot, name)] = hash;
    this.write(records);
  }

  /** A user-scope tool created or updated on this machine is trusted at once. A project tool is never recorded by creation. */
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
