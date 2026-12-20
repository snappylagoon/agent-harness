import type { SessionFileUnit } from "../records";

export interface ISessionFileUnits {
  replaceForFile(fileId: string, units: readonly SessionFileUnit[]): Promise<void>;

  listByFile(fileId: string, range?: { readonly from?: number; readonly to?: number }): Promise<SessionFileUnit[]>;

  get(id: string): Promise<SessionFileUnit | null>;

  countByFile(fileId: string): Promise<number>;

  deleteForFile(fileId: string): Promise<number>;

  deleteForSession(sessionId: string): Promise<number>;
}
