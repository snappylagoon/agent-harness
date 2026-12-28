import type { ISessionUnitOfWork } from "@agent-harness/sessions";
import type { MikroUnit } from "../Unit";

/**
 * The applied-event fence of a turn is one number on the turn row: `last_applied_seq`.
 *
 * It is enough because the journal writes the events of one turn in strictly increasing seq order:
 * the emitter assigns seq under its lock (and resumes from the last seq of the turn), the batch keeps
 * arrival order, and one writer owns a turn. So "seq <= last_applied_seq" means "already applied".
 * A repeated seq inside one batch is caught by the journal's own `seen` set before it reaches here.
 */
type ISessionEventRepository = ISessionUnitOfWork["events"];

export class MikroSessionEventRepository implements ISessionEventRepository {
  constructor(private readonly unit: MikroUnit) {}

  async applied(turnId: string, seq: number): Promise<boolean> {
    return seq <= (await this.last(turnId));
  }

  async mark(turnId: string, seq: number, _kind: string): Promise<void> {
    await this.unit.use(async (em) => {
      await em.execute("update session_turns set last_applied_seq = ? where id = ? and last_applied_seq < ?", [seq, turnId, seq]);
    });
  }

  async last(turnId: string): Promise<number> {
    const found = await this.unit.use(async (em) => await em.execute<{ last_applied_seq: number | string }[]>("select last_applied_seq from session_turns where id = ?", [turnId]));
    return Number(found[0]?.last_applied_seq ?? 0);
  }
}
