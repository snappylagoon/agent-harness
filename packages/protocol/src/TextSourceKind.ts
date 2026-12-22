export const TextSourceKind = {
  Skill: "skill",
  Prompt: "prompt",
  Command: "command",
  CommandLine: "command_line",
} as const;
export type TextSourceKind = (typeof TextSourceKind)[keyof typeof TextSourceKind];
export const TEXT_SOURCE_KINDS = Object.values(TextSourceKind) as [TextSourceKind, ...TextSourceKind[]];

export const isHiddenTextSource = (kind: string | undefined): boolean => kind === TextSourceKind.Skill || kind === TextSourceKind.Prompt || kind === TextSourceKind.Command;

export const isDisplayOnlyTextSource = (kind: string | undefined): boolean => kind === TextSourceKind.CommandLine;
