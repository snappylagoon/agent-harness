import type * as Commands from "@agent-harness/plugin-commands";

/** Narrow host-owned capability over the commands plugin's catalogue, resolution and policy. */
export type HostCommands = {
  readonly standing: typeof Commands.CommandStanding;
  readonly defaultPolicy: typeof Commands.DEFAULT_COMMAND_POLICY;
  readonly resolutionKind: typeof Commands.ResolutionKind;
  readonly argumentHint: typeof Commands.argumentHint;
  readonly buildCatalogue: typeof Commands.buildCatalogue;
  readonly describeProblem: typeof Commands.describeProblem;
  readonly disabledReason: typeof Commands.disabledReason;
  readonly requiresOf: typeof Commands.requiresOf;
  readonly resolve: typeof Commands.resolveCommand;
};
