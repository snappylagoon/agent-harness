/**
 * The model a session runs when it names none: `<provider id>:<offering id>`. The default is the scripted test model (no network, no credentials).
 * The launcher can name another (`AGENT_HARNESS_AGENT_MODEL`, read by the shell: the WebView2 live specs set it to their `AGH_E2E_MODEL`, so a new
 * session, a delegate or a turn with no model of its own runs on the model under test and no "Model changed" notice appears); a developer's
 * build can set VITE_AGENT_MODEL (a test aid, not a default). The launcher wins over the build, the build over the scripted model.
 */
export const DEFAULT_AGENT_MODEL = "fake:scripted";

const named = (value: string | null | undefined): value is string => value !== undefined && value !== null && value.trim() !== "";

export function resolveAgentModel(launcher: string | null | undefined, build: string | undefined): string {
  if (named(launcher)) {
    return launcher.trim();
  }
  return named(build) ? build.trim() : DEFAULT_AGENT_MODEL;
}
