
import { GLOB_MAX, globToRegExp } from "@agent-harness/core";
import { refused } from "./Refused";

export { GLOB_MAX };

export const factPath = (factId: string): string => `memory/facts/${factId}`;

export const edgePath = (sessionId: string, position: number, edge: "first" | "last"): string =>
  `sessions/${sessionId}/turns/${position}/${edge}`;

export const summaryPath = (sessionId: string, position: number): string => `sessions/${sessionId}/turns/${position}/summary`;

export const fileUnitPath = (sessionId: string, fileId: string, unitIndex: number): string => `sessions/${sessionId}/files/${fileId}/${unitIndex}`;

export function globRegExp(glob: string | null | undefined): RegExp {
  try {
    return globToRegExp(glob);
  } catch (error) {
    throw refused(error);
  }
}
