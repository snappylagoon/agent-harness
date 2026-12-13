/** Catalogue storage contract. Saving source never admits or executes a run. */
export const AUTOMATION_SOURCE_MAX_BYTES = 256 * 1024;
export const AUTOMATION_DOCUMENT_KIND = "automation_script" as const;
export const AutomationScriptState = { Active: "active", Deleted: "deleted" } as const;
export type AutomationScriptState = (typeof AutomationScriptState)[keyof typeof AutomationScriptState];
