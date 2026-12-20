
export const LabelTier = {
  Primary: "primary",
} as const;
export type LabelTier = (typeof LabelTier)[keyof typeof LabelTier];

export const COMPACT_BELOW: Readonly<Record<LabelTier, string>> = {
  [LabelTier.Primary]: "32rem",
};

export const LABEL_HIDDEN: Readonly<Record<LabelTier, string>> = {
  [LabelTier.Primary]: "@max-[32rem]/chat:hidden",
};

export const FOOTER_ROW = "flex-nowrap gap-1.5 overflow-hidden whitespace-nowrap @max-[20rem]/chat:gap-0 @max-[20rem]/chat:px-1.5";

export const FOOTER_START = "-m-0.5 flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden p-0.5 @max-[20rem]/chat:gap-0.5 [&>*]:shrink-0";

export const FOOTER_END = "ml-auto flex shrink-0 items-center gap-1.5 @max-[20rem]/chat:gap-1 [&>*]:shrink-0";

export const METER_COMPACT = "@max-[22rem]/chat:sr-only @max-[22rem]/chat:focus-visible:not-sr-only";

export const STATUS_ROW = "mt-0.5 hidden min-h-(--chrome-control-height) flex-nowrap items-center gap-2 overflow-x-clip whitespace-nowrap px-0.5 has-[button]:flex";

export const STATUS_START = "flex min-w-0 flex-1 items-center gap-1";

export const STATUS_END = "ml-auto flex shrink-0 items-center";

const STATUS_CHIP = "h-(--chrome-control-height) text-muted-foreground [&>svg]:shrink-0";
export const STATUS_FOLDERS_CHIP = `${STATUS_CHIP} min-w-22 max-w-56 shrink-[4] [&>span]:min-w-0`;
export const STATUS_WORKSPACE_CHIP = `${STATUS_CHIP} min-w-9 max-w-72 shrink`;
