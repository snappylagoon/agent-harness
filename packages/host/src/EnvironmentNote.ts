import type { AiTurnNote } from "@agent-harness/agent";

import { NoteName } from "./NoteName";
import type { SystemInfo } from "./SystemInfo";

function localDate(now: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export function environmentNote(context: { readonly now: () => Date; readonly system: SystemInfo }): AiTurnNote {
  const { system } = context;
  const text = [
    `date: ${localDate(context.now(), system.timeZone)}`,
    `platform: ${system.platform} (${system.arch})`,
    `os_version: ${system.osVersion}`,
    `shell: ${system.shell}`,
    `timezone: ${system.timeZone}`,
  ].join("\n");
  return { name: NoteName.Environment, text, idle: false };
}
