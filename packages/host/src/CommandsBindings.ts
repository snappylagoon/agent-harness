import {
  CommandStanding,
  DEFAULT_COMMAND_POLICY,
  ResolutionKind,
  argumentHint,
  buildCatalogue,
  describeProblem,
  disabledReason,
  requiresOf,
  resolveCommand,
} from "@agent-harness/plugin-commands";

import type { HostCommands } from "./HostCommands";

/** The host composition root wiring the concrete commands plugin operations into HostCommands. */
export const hostCommands = {
  standing: CommandStanding,
  defaultPolicy: DEFAULT_COMMAND_POLICY,
  resolutionKind: ResolutionKind,
  argumentHint,
  buildCatalogue,
  describeProblem,
  disabledReason,
  requiresOf,
  resolve: resolveCommand,
} satisfies HostCommands;
