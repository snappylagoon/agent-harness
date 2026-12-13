import type { SessionMemoryLabel } from "../records";

/**
 * `ISessionMemoryLabelRepository`: the tenant's label registry (`records/MemoryLabel.ts`). A name is unique in a tenant;
 * every name given here is already in its normal form (`normalTag`).
 */
export interface ISessionMemoryLabelRepository {
  /** Every label of the tenant, by name. */
  list(tenant: string): Promise<readonly SessionMemoryLabel[]>;

  get(tenant: string, name: string): Promise<SessionMemoryLabel | null>;

  getById(id: string): Promise<SessionMemoryLabel | null>;

  /** Insert a label; the caller has checked the name is free. */
  add(label: SessionMemoryLabel): Promise<void>;

  /** Insert the label unless the tenant has the name already (idempotent, for seeding and for a model's labels). */
  ensure(label: SessionMemoryLabel): Promise<void>;

  /** Write the label's name, use and description. */
  save(label: SessionMemoryLabel): Promise<void>;

  delete(id: string): Promise<void>;
}
