import type { AutomationScript } from "../records/AutomationScript";

export interface IAutomationScriptRepository {
  add(script: AutomationScript): Promise<void>;
  get(id: string): Promise<AutomationScript | null>;
  list(sessionId: string, options: { limit: number; cursor?: string }): Promise<AutomationScript[]>;
  /** Atomic compare-and-swap; deletion participates in the same revision race. */
  replace(script: AutomationScript, expectedRevision: number): Promise<boolean>;
}
