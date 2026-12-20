import type { HostLoop } from "@agent-harness/core";
import type { SessionEnv } from "@agent-harness/sessions/services";
import type { IHost } from "../Host";

/** What the host's method files need of the host: its units of work, its name, and a way to run work with no caller waiting. */
export type MethodsContext = {
  readonly worker: string;
  /** `IHost.withEnv`: a unit, committed when the work returns. */
  withEnv<T>(work: (env: SessionEnv) => PromiseLike<T>): Promise<T>;
  withReadEnv<T>(work: (env: SessionEnv) => PromiseLike<T>): Promise<T>;
  /** Run `work` in the background: a failure is reported to the host's listeners (`failed`, named `name`), never thrown to anyone; `dispose` waits for it. */
  detach(name: HostLoop, work: () => Promise<unknown>): void;
};

/** What the ops methods (traces, jobs, admin, changes) need of the host: its kernel, tenant and units of work. */
export type OpsHost = Pick<IHost, "kernel" | "tenant" | "withEnv" | "withReadEnv" | "env" | "collectFiles" | "drain">;
