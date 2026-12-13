/**
 * `glob` mode: a glob over the virtual path of each thing a search reaches. The grammar of the paths:
 *
 *     memory/facts/<fact id>
 *     sessions/<session id>/turns/<position>/first        a turn's first edge (its request)
 *     sessions/<session id>/turns/<position>/last         a turn's last edge (its answer)
 *     sessions/<session id>/turns/<position>/summary      a turn's summary
 *     sessions/<session id>/files/<file id>/<unit index>  a text unit of an attached file (a page, a slide, a sheet; index from 0)
 *
 * `<position>` is the turn's place in its session (from 1). A turn whose first and last message are one has only `first`.
 *
 * The glob: `*` is any run of characters but `/`, `**` any run at all, `?` one character but `/`, `{a,b}` either. Case
 * matters; nothing else is special.
 */

import { GLOB_MAX, globToRegExp } from "@agent-harness/core";
import { refused } from "./Refused";

export { GLOB_MAX };

export const factPath = (factId: string): string => `memory/facts/${factId}`;

export const edgePath = (sessionId: string, position: number, edge: "first" | "last"): string =>
  `sessions/${sessionId}/turns/${position}/${edge}`;

export const summaryPath = (sessionId: string, position: number): string => `sessions/${sessionId}/turns/${position}/summary`;

export const fileUnitPath = (sessionId: string, fileId: string, unitIndex: number): string => `sessions/${sessionId}/files/${fileId}/${unitIndex}`;

/** The glob as a regular expression over a whole path. `SessionRefused`: `invalid_input`, `pattern_too_long`, `bad_pattern`. */
export function globRegExp(glob: string | null | undefined): RegExp {
  try {
    return globToRegExp(glob);
  } catch (error) {
    throw refused(error);
  }
}
