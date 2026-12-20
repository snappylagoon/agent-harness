import type { SessionMemoryLabel } from "../records";

export interface ISessionMemoryLabelRepository {
  list(tenant: string): Promise<readonly SessionMemoryLabel[]>;

  get(tenant: string, name: string): Promise<SessionMemoryLabel | null>;

  getById(id: string): Promise<SessionMemoryLabel | null>;

  add(label: SessionMemoryLabel): Promise<void>;

  ensure(label: SessionMemoryLabel): Promise<void>;

  save(label: SessionMemoryLabel): Promise<void>;

  delete(id: string): Promise<void>;
}
