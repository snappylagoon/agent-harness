/**
 * Where a text part of a message that is not the person's plain words came from (the `source.kind` of a text part). One home for the wire strings.
 *
 * - `skill`: a skill body the host appended for a `$name` mention. The model reads it; the person does not (the app shows a badge).
 * - `command`: the expansion of a prompt command (`/review src/a.ts`). The model reads it; the person does not.
 * - `command_line`: the line the person typed for that command. The person reads it; the model never does (the expansion stands for it).
 */
export const TextSourceKind = {
  Skill: "skill",
  Command: "command",
  CommandLine: "command_line",
} as const;
export type TextSourceKind = (typeof TextSourceKind)[keyof typeof TextSourceKind];
export const TEXT_SOURCE_KINDS = Object.values(TextSourceKind) as [TextSourceKind, ...TextSourceKind[]];

/** A source whose part the model reads but the person does not: a skill body, a command's expansion. */
export const isHiddenTextSource = (kind: string | undefined): boolean => kind === TextSourceKind.Skill || kind === TextSourceKind.Command;

/** A source whose part the person reads but the model never does: the typed line of a prompt command. */
export const isDisplayOnlyTextSource = (kind: string | undefined): boolean => kind === TextSourceKind.CommandLine;
