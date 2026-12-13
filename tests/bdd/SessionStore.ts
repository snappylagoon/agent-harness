import { StaticAgentSource } from "@agent-harness/sessions/Agents";
import type { AiAgent } from "@agent-harness/agent/Agent";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import type { Session } from "@agent-harness/sessions/records/index";
import { type SessionEnv, createSessionEnv } from "@agent-harness/sessions/services/Support";
import { fresh, seedSession } from "../db/support";

export const LEAD_OWNER = AiCallerSchema.parse({ id: "tester@example.com" });

/** The session store of the sub-agent sessions feature: an in-memory database with one lead session. */
export class SessionStore {
  readonly made = fresh();

  lead: Session | null = null;

  /** The lead's turn the last `ask` ran, once it started. */
  leadTurnId: string | null = null;

  /** Per sub-agent name: how long each of its model calls takes, so a run can be stopped while it works. */
  readonly delays = new Map<string, number>();

  private current: SessionEnv | null = null;

  async open(): Promise<void> {
    const seeded = await seedSession(this.made.uow, { ownerId: LEAD_OWNER.id });
    await this.made.uow.commit();
    this.lead = seeded.session;
  }

  /** The environment, whose agents are `agent` (the lead, committing through each turn's journal). */
  env(agent: AiAgent | null = null): SessionEnv {
    if (agent !== null) {
      this.current = createSessionEnv({
        uow: this.made.uow,
        clock: this.made.clock,
        heartbeatSeconds: 0,
        agents: new StaticAgentSource((_session, _config, commit) => agent.withCommit(commit)),
      });
    }
    this.current ??= createSessionEnv({ uow: this.made.uow, clock: this.made.clock, heartbeatSeconds: 0 });
    return this.current;
  }

  get session(): Session {
    if (this.lead === null) {
      throw new Error("no session store: add 'Given a session store'");
    }
    return this.lead;
  }
}
