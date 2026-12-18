/**
 * The community gate (docs/PLUGINS.md, "Community plugins"): one choice per person, `restricted` or `allowed`, `restricted` until they change it.
 * While it is `restricted`, no community plugin (source `marketplace`, type engine) mounts, and the install, enable and update calls are refused.
 * The choice is a small JSON file beside the plugin overrides file, like the safe mode flag. A host without an overrides file keeps it in memory.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const CommunityGate = { Restricted: "restricted", Allowed: "allowed" } as const;
export type CommunityGate = (typeof CommunityGate)[keyof typeof CommunityGate];

/** The file that keeps the gate, beside the plugin overrides file. */
export const COMMUNITY_GATE_FILE = "community-gate.json";

export const communityGatePath = (overridesPath: string | undefined): string | undefined =>
  overridesPath === undefined || overridesPath === "" ? undefined : join(dirname(overridesPath), COMMUNITY_GATE_FILE);

export class CommunityGateStore {
  private held: CommunityGate = CommunityGate.Restricted;

  constructor(private readonly path: string | undefined) {}

  /** The gate now. A file that cannot be read means `restricted`. */
  get(): CommunityGate {
    if (this.path === undefined || !existsSync(this.path)) {
      return this.path === undefined ? this.held : CommunityGate.Restricted;
    }
    try {
      const parsed = JSON.parse(readFileSync(this.path, "utf8")) as { gate?: unknown };
      return parsed.gate === CommunityGate.Allowed ? CommunityGate.Allowed : CommunityGate.Restricted;
    } catch {
      return CommunityGate.Restricted;
    }
  }

  set(gate: CommunityGate): void {
    this.held = gate;
    if (this.path !== undefined) {
      mkdirSync(dirname(this.path), { recursive: true });
      writeFileSync(this.path, `${JSON.stringify({ version: 1, gate }, null, 2)}\n`);
    }
  }
}
