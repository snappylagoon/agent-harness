/**
 * Driving a coding CLI as a process: the lines it prints, the process around them, and what a binding says of its CLI.
 *
 * - `Lines.ts`: bytes in chunks of any size to whole lines
 * - `Process.ts`: start the CLI, read its lines, stop its whole tree
 * - `Events.ts`: what a CLI said, in a binding-neutral form
 * - `Prompt.ts`: the prompt on stdin, the same for every binding
 * - `Normaliser.ts`: what a CLI said becomes what a harness reports
 * - `Environment.ts`: the allowlisted environment a CLI is started with
 * - `Host.ts`: the host of a turn, the same for every binding: our tools served to the CLI, its approvals and the
 *   questions of `ask_user_question` answered by a person
 * - `Route.ts`: a `provider:model` or a profile, and the launch a binding renders it into (with, for a model the CLI's own
 *   API cannot reach, the local endpoint its binding serves: `IAiCliModelEndpointBinding`)
 * - `Harness.ts`: `CliHarness`, which ties them together
 */

export { AMBIENT_LOGIN, cliEnvironment } from "./Environment";
export { CliHarness } from "./Harness";
export type { CliHarnessOptions, IAiCliBinding } from "./Harness";
export { AiCliLaunchSchema, AiCliRefusalSchema, AiHarnessProfileSchema } from "./Route";
export type {
  AiCliLaunch,
  AiCliLaunchInput,
  AiCliRefusal,
  AiHarnessProfile,
  IAiCliModelEndpoint,
  IAiCliModelEndpointBinding,
} from "./Route";
