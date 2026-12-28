import type { HostLoop } from "@agent-harness/core";
import type { SessionEnv } from "@agent-harness/sessions/services";
import type { IHost } from "../Host";

export type MethodsContext = {
  readonly worker: string;
  withEnv<T>(work: (env: SessionEnv) => PromiseLike<T>): Promise<T>;
  withReadEnv<T>(work: (env: SessionEnv) => PromiseLike<T>, label?: string): Promise<T>;
  detach(name: HostLoop, work: () => Promise<unknown>): void;
};

export type OpsHost = Pick<IHost, "kernel" | "seams" | "secrets" | "council" | "prompts" | "providers" | "modelCatalogue" | "uiPlugins" | "trace" | "pluginData" | "tenant" | "withEnv" | "withReadEnv" | "env" | "collectFiles" | "drain">;
