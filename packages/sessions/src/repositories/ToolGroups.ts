import type { ToolGroupRecord } from "../records";

/** `IToolGroupRepository`: the custom tool groups (`records/ToolGroup.ts`), host-wide. A name is unique. */
export interface IToolGroupRepository {
  /** Every group, by name. */
  list(): Promise<readonly ToolGroupRecord[]>;

  get(id: string): Promise<ToolGroupRecord | null>;

  getByName(name: string): Promise<ToolGroupRecord | null>;

  /** Insert the group, or replace the one with its id (the creation time is kept); the caller has checked the name is free. */
  put(group: ToolGroupRecord): Promise<ToolGroupRecord>;

  /** Remove the group; whether one was there. */
  delete(id: string): Promise<boolean>;
}
