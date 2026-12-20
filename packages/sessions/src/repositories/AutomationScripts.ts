import type { AutomationScript } from "../records/AutomationScript";

export interface IAutomationScriptRepository {
  add(script: AutomationScript): Promise<void>;
  get(id: string): Promise<AutomationScript | null>;
  list(sessionId: string, options: { limit: number; cursor?: string }): Promise<AutomationScript[]>;
  replace(script: AutomationScript, expectedRevision: number): Promise<boolean>;
}
