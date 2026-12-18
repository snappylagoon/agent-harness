import type { ComputerProfileRecord } from "../records";

/** `IComputerProfileRepository`: the computer access profiles (`records/ComputerProfile.ts`), host-wide. A name is unique. */
export interface IComputerProfileRepository {
  /** Every profile, by name. */
  list(): Promise<readonly ComputerProfileRecord[]>;

  get(id: string): Promise<ComputerProfileRecord | null>;

  getByName(name: string): Promise<ComputerProfileRecord | null>;

  /** Insert the profile, or replace the one with its id (the creation time is kept; a put of identical content changes nothing); the caller has checked the name is free. */
  put(profile: ComputerProfileRecord): Promise<ComputerProfileRecord>;

  /** Remove the profile; whether one was there. */
  delete(id: string): Promise<boolean>;
}
