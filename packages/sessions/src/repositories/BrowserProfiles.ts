import type { BrowserProfileRecord } from "../records";

/** `IBrowserProfileRepository`: the browser access profiles (`records/BrowserProfile.ts`), host-wide. A name is unique. */
export interface IBrowserProfileRepository {
  /** Every profile, by name. */
  list(): Promise<readonly BrowserProfileRecord[]>;

  get(id: string): Promise<BrowserProfileRecord | null>;

  getByName(name: string): Promise<BrowserProfileRecord | null>;

  /** Insert the profile, or replace the one with its id (the creation time is kept; a put of identical content changes nothing); the caller has checked the name is free. */
  put(profile: BrowserProfileRecord): Promise<BrowserProfileRecord>;

  /** Remove the profile; whether one was there. */
  delete(id: string): Promise<boolean>;
}
