/** The names of the turn notes the host writes (`<note name="...">`): the one home of these strings. */
export const NoteName = {
  Folders: "workspace_folders",
  Project: "project",
  Environment: "environment",
  Git: "git",
  User: "user",
  Meter: "meter",
  RunningChildren: "running_child_sessions",
} as const;
export type NoteName = (typeof NoteName)[keyof typeof NoteName];

/** The notes a session gets when its `notes.enabled` setting is unset. `user` and `meter` are never on unless the setting names it. */
export const DEFAULT_NOTES_ENABLED: readonly NoteName[] = [NoteName.Environment, NoteName.Git];

/** Whether the session's `notes.enabled` setting (or the default when unset) names the note. */
export function noteEnabled(settings: { readonly notes?: { readonly enabled?: readonly string[] } }, name: string): boolean {
  return (settings.notes?.enabled ?? DEFAULT_NOTES_ENABLED).includes(name);
}
