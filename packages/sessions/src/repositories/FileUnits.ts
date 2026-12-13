import type { SessionFileUnit } from "../records";

/**
 * `ISessionFileUnits`: the text units of extracted files (`SessionFileUnit`), derived data. It only stores: whether the caller may
 * see the session is the service's check. A method that removes units removes their vectors and embedding jobs too (the unit's
 * id is the owner id of a `file_unit` vector), so nothing of a unit outlives it.
 */
export interface ISessionFileUnits {
  /** Replace the file's units by `units` (the old ones, with their vectors and jobs, go first). */
  replaceForFile(fileId: string, units: readonly SessionFileUnit[]): Promise<void>;

  /** The file's units by unit index; `from` and `to` are unit indexes, both inclusive, either may be left out. */
  listByFile(fileId: string, range?: { readonly from?: number; readonly to?: number }): Promise<SessionFileUnit[]>;

  get(id: string): Promise<SessionFileUnit | null>;

  countByFile(fileId: string): Promise<number>;

  /** Remove the file's units, with their vectors and jobs. How many units. */
  deleteForFile(fileId: string): Promise<number>;

  /** Remove the session's units, with their vectors and jobs. How many units. */
  deleteForSession(sessionId: string): Promise<number>;
}
