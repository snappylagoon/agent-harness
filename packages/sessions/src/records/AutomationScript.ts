import { newId } from "@agent-harness/core";
import { AutomationScriptState } from "@agent-harness/protocol";

export type AutomationManifest = { apiVersion: 1; language: "javascript" | "typescript" };
export type AutomationScript = {
  id: string;
  tenant: string;
  sessionId: string;
  name: string;
  revision: number;
  sourceSha256: string;
  manifest: AutomationManifest;
  state: AutomationScriptState;
  createdAt: Date;
  updatedAt: Date;
};
export type AutomationScriptSummary = Omit<AutomationScript, "tenant" | "state">;
export type AutomationScriptDocument = AutomationScriptSummary & { source: string };
export function newAutomationScript(init: Omit<AutomationScript, "id" | "state" | "revision">): AutomationScript {
  return { id: newId(), revision: 1, state: AutomationScriptState.Active, ...init };
}
