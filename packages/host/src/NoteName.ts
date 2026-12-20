export const NoteName = {
  Folders: "workspace_folders",
  Project: "project",
  Environment: "environment",
  Git: "git",
  User: "user",
  Meter: "meter",
  SystemReminder: "system_reminder",
} as const;
export type NoteName = (typeof NoteName)[keyof typeof NoteName];

export const DEFAULT_NOTES_ENABLED: readonly NoteName[] = [NoteName.Environment, NoteName.Git];

export function noteEnabled(settings: { readonly notes?: { readonly enabled?: readonly string[] } }, name: string): boolean {
  return (settings.notes?.enabled ?? DEFAULT_NOTES_ENABLED).includes(name);
}
