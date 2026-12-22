
import { HandIcon, ShieldAlertIcon, ShieldCheckIcon } from "lucide-react";
import type { ComponentType } from "react";

export const PermissionChoice = { Ask: "ask", AutoDecide: "auto_decide", FullAccess: "full_access" } as const;
export type PermissionChoice = (typeof PermissionChoice)[keyof typeof PermissionChoice];

export interface PermissionModeEntry {
  readonly id: PermissionChoice;
  readonly label: string;
  readonly tooltip: string;
  readonly icon: ComponentType<{ className?: string }>;
}

export const PERMISSION_MODES: readonly PermissionModeEntry[] = [
  { id: PermissionChoice.Ask, label: "Always ask", tooltip: "Actions that change something ask before running", icon: HandIcon },
  { id: PermissionChoice.AutoDecide, label: "Auto decide", tooltip: "A model checks and assesses actions that change something. Safe ones run, the rest ask you", icon: ShieldCheckIcon },
  { id: PermissionChoice.FullAccess, label: "Full access", tooltip: "Tools run without routine approval. Credential and plugin safeguards can still ask", icon: ShieldAlertIcon },
];

export const DEFAULT_PERMISSION: PermissionChoice = PermissionChoice.Ask;

export const PERMISSION_ORDER: readonly PermissionChoice[] = PERMISSION_MODES.map((mode) => mode.id);

export const permissionModeOf = (choice: PermissionChoice): PermissionModeEntry => PERMISSION_MODES.find((mode) => mode.id === choice) ?? (PERMISSION_MODES[0] as PermissionModeEntry);

type Mode = "manual" | "auto" | "bypass_permissions";

export function permissionsOf(choice: PermissionChoice): { readonly mode: Mode; readonly allow: readonly string[] } {
  switch (choice) {
    case PermissionChoice.AutoDecide:
      return { mode: "auto", allow: [] };
    case PermissionChoice.FullAccess:
      return { mode: "bypass_permissions", allow: [] };
    default:
      return { mode: "manual", allow: [] };
  }
}

export const configOf = (choice: PermissionChoice): { readonly agent: { readonly permissions: ReturnType<typeof permissionsOf> } } => ({ agent: { permissions: permissionsOf(choice) } });

const record = (value: unknown): Record<string, unknown> | null => (value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

export function choiceOfConfig(effective: unknown): PermissionChoice {
  const permissions = record(record(record(effective)?.["agent"])?.["permissions"]);
  const mode = permissions?.["mode"];
  if (mode === "bypass_permissions" || mode === "autonomous" || permissions?.["autonomous"] === true) {
    return PermissionChoice.FullAccess;
  }
  return mode === "auto" ? PermissionChoice.AutoDecide : PermissionChoice.Ask;
}


export const folderAccessFor = (choice: PermissionChoice): "ask" | "full" => (choice === PermissionChoice.FullAccess ? "full" : "ask");
