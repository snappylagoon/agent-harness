export const DEFAULT_AGENT_MODEL = "deepseek:deepseek-flash";

const named = (value: string | null | undefined): value is string => value !== undefined && value !== null && value.trim() !== "";

export function resolveAgentModel(launcher: string | null | undefined, build: string | undefined): string {
  if (named(launcher)) {
    return launcher.trim();
  }
  return named(build) ? build.trim() : DEFAULT_AGENT_MODEL;
}
