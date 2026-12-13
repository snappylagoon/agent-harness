import type { AiTurnNote } from "@agent-harness/agent";

import { NoteName } from "./NoteName";
import type { SystemInfo } from "./SystemInfo";

/** The date as `YYYY-MM-DD` in `timeZone` (the `en-CA` format), so a clock and a zone give one stable text. */
function localDate(now: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/**
 * The environment note: date, platform and arch, OS version, shell and time zone, in this fixed key order so the text is
 * deterministic. Never idle. The agent layer writes it on the first turn and again when a line changes (once a day).
 */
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
