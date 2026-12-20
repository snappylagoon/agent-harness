import type { ToolGroupRecord } from "../records";

export interface IToolGroupRepository {
  list(): Promise<readonly ToolGroupRecord[]>;

  get(id: string): Promise<ToolGroupRecord | null>;

  getByName(name: string): Promise<ToolGroupRecord | null>;

  put(group: ToolGroupRecord): Promise<ToolGroupRecord>;

  delete(id: string): Promise<boolean>;
}
