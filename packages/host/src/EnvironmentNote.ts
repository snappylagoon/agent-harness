import type { NoteSection } from "./NoteSection";
import type { SystemInfo } from "./SystemInfo";

export function environmentNote(context: { readonly system: SystemInfo }): NoteSection {
  const { system } = context;
  return {
    fields: { environment: { platform: `${system.platform} (${system.arch})`, os_version: system.osVersion, shell: system.shell, timezone: system.timeZone } },
  };
}
