
import type { AiCaller } from "@agent-harness/core/Caller";
import type { Clock } from "@agent-harness/core/Clock";
import type { IAiFileResolver } from "@agent-harness/core";
import type { IAiGenerator } from "@agent-harness/core/Execution";
import type { IdFactory } from "@agent-harness/core/Ids";
import type { AiSteering } from "../engine/Steering";
import type { AiApprover } from "../tools/Approval";
import type { IAiJobHost } from "../tools/Jobs";
import type { IAiDelegateRunner } from "../Delegates";
import type { AiToolAccess, IAiToolRuntime } from "../tools/Contract";
import type { AiPermissionSettings } from "../tools/Permissions";
import type { AiToolSet } from "../tools/Toolset";

export interface IAiCancelView {
  readonly requested: string | null;
  wait(): Promise<string>;
}

export interface IAiHarnessServices {
  readonly generator: IAiGenerator;
  readonly tools: IAiToolRuntime | null;
  readonly toolset: AiToolSet;
  readonly approver: AiApprover | null;
  readonly askTimeout: number | null;
  readonly approvalTimeout: number | null;
  readonly ids: IdFactory;
  readonly caller: AiCaller | null;
  readonly autoApprove: AiToolAccess | null;
  readonly permissions: AiPermissionSettings | null;
  readonly toolAccess?: AiToolAccess | null;
  readonly steering?: Pick<AiSteering, "observe" | "acknowledge">;
  readonly cancellation: IAiCancelView;
  readonly clock: Clock;
  readonly jobs?: IAiJobHost | null;
  readonly delegates?: IAiDelegateRunner | null;
  /** Resolves stored file references for a prompt that carries them (a CLI harness prompt inlines the text files). */
  readonly files?: IAiFileResolver | null;
}
