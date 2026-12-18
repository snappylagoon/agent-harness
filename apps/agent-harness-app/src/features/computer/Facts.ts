import type { AgentClient } from "@agent-harness/client-sdk";
import { ComputerTakeoverReport, ComputerTargetPhase } from "@agent-harness/protocol/ComputerAutomation";
import { ComputerShellFactKind } from "./Shell";
import type { ComputerShellPort } from "./Shell";
import { firstActiveStatus } from "./StopState";

/** The reason each shell fact reports to the host. `stop_all` reports no takeover: it revokes. */
const REPORT_OF = {
  [ComputerShellFactKind.TakeoverDetected]: ComputerTakeoverReport.UserTakeover,
  [ComputerShellFactKind.ElevatedWindowFocused]: ComputerTakeoverReport.ElevatedWindow,
} as const;

/**
 * The person's controls on the native facts: a takeover or an elevated window is reported for the attached target; a double Escape revokes every active grant
 * of the sessions on screen and releases the held input. Every call is best effort: the shell holds the window and the host is the authority, so a failed
 * report leaves the host as it is and the next status shows the truth.
 */
export function connectComputerFacts(client: AgentClient, shell: ComputerShellPort, sessionIds: () => readonly string[], changed: () => void = () => undefined): () => void {
  const statuses = (): Promise<Awaited<ReturnType<AgentClient["computer"]["status"]>>[]> =>
    Promise.all(sessionIds().map((sessionId) => client.computer.status({ sessionId }).catch(() => null))).then((all) => all.filter((s) => s !== null));
  const report = async (reason: (typeof REPORT_OF)[keyof typeof REPORT_OF]): Promise<void> => {
    for (const status of await statuses()) {
      if (status.target && status.target.phase !== ComputerTargetPhase.Closed) await client.computer.takeover.report({ targetId: status.target.id, reason }).catch(() => undefined);
    }
    changed();
  };
  const stopAll = async (): Promise<void> => {
    await shell.releaseAll().catch(() => undefined);
    for (const status of await statuses()) {
      const grant = firstActiveStatus([status])?.grant;
      if (grant) await client.computer.grants.revoke({ grantId: grant.id, expectedRevision: grant.revision }).catch(() => undefined);
    }
    changed();
  };
  return shell.onFact((kind) => {
    if (kind === ComputerShellFactKind.StopAll) void stopAll();
    else void report(REPORT_OF[kind]);
  });
}
