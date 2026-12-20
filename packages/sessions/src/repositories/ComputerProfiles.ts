import type { ComputerProfileRecord } from "../records";

export interface IComputerProfileRepository {
  list(): Promise<readonly ComputerProfileRecord[]>;

  get(id: string): Promise<ComputerProfileRecord | null>;

  getByName(name: string): Promise<ComputerProfileRecord | null>;

  put(profile: ComputerProfileRecord): Promise<ComputerProfileRecord>;

  delete(id: string): Promise<boolean>;
}
