import type { BrowserProfileRecord } from "../records";

export interface IBrowserProfileRepository {
  list(): Promise<readonly BrowserProfileRecord[]>;

  get(id: string): Promise<BrowserProfileRecord | null>;

  getByName(name: string): Promise<BrowserProfileRecord | null>;

  put(profile: BrowserProfileRecord): Promise<BrowserProfileRecord>;

  delete(id: string): Promise<boolean>;
}
