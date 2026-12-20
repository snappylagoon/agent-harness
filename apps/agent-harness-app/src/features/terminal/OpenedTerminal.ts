import type { PanePlacement } from "@agent-harness/protocol/PanePlacement";

import { parsePlacement } from "../layout/Placement";
import { TERMINAL_OPEN_TOOL } from "./Constants";


export type OpenedTerminal = { readonly id: string; readonly title: string; readonly cwd: string; readonly status: string; readonly placement: PanePlacement | null };

const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);

export function openedTerminal(toolName: string, output: string | null): OpenedTerminal | null {
  if (toolName !== TERMINAL_OPEN_TOOL || output === null) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  const dict = parsed as Record<string, unknown>;
  const id = text(dict["id"]);
  return id === null ? null : { id, title: text(dict["title"]) ?? "terminal", cwd: text(dict["cwd"]) ?? "", status: text(dict["status"]) ?? "running", placement: parsePlacement(dict["placement"]) };
}
