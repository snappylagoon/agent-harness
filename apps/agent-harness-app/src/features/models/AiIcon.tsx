import { cn } from "cn";
import type { ReactNode } from "react";

import { AiIconScope, aiIconFor } from "./AiIcons";
import type { AiIconQuery } from "./AiIcons";

// The icon files are bundled with the app: Vite turns each `new URL(<template>, import.meta.url)` into a hashed asset next to the build (a glob of the folder), and in the
// dev server and under `bun test` it is a plain URL of the file. Either way no request leaves the app. (`import.meta.glob` is Vite only: it breaks every bun test that imports this.)
const urlOf = (file: string): string => new URL(`../../assets/ai-icons/${file}`, import.meta.url).href;

/** Whether an icon exists for the query (the caller keeps its own fallback when it does not). */
export const hasAiIcon = (query: AiIconQuery): boolean => {
  const icon = aiIconFor(query);
  return icon !== null;
};

/**
 * The icon of a provider, lab or model, or `fallback` when none is known. Decorative (`aria-hidden`) unless a `label` is given. The size comes from
 * `className` (`size-5` by default). A logo that is all black is inverted in the dark theme (the manifest flags it `monochrome`).
 */
export function AiIcon({ label, className, fallback = null, ...query }: AiIconQuery & { readonly label?: string; readonly className?: string; readonly fallback?: ReactNode }) {
  const icon = aiIconFor(query);
  if (icon === null) {
    return <>{fallback}</>;
  }
  const src = urlOf(icon.file);
  return (
    <img
      src={src}
      alt={label ?? ""}
      {...(label === undefined ? { "aria-hidden": true } : {})}
      draggable={false}
      data-ai-icon={icon.key}
      className={cn("size-5 shrink-0 object-contain", icon.monochrome && "dark:invert", className)}
    />
  );
}

/** The two sizes of a mark: `md` is the picker's 20px tile (a 14px icon), `sm` the 16px tile of a text row (a 12px icon). */
export const AiMarkSize = { Sm: "sm", Md: "md" } as const;
export type AiMarkSize = (typeof AiMarkSize)[keyof typeof AiMarkSize];
const MARK: Readonly<Record<AiMarkSize, { readonly tile: string; readonly icon: string }>> = {
  sm: { tile: "size-4 rounded text-[0.55rem]", icon: "size-3" },
  md: { tile: "size-5 rounded-md text-[0.65rem]", icon: "size-3.5" },
};

/**
 * An icon in a tile of fixed size, or the first letter of `name` when no icon is known: the tile never changes size, so a list of rows stays aligned. Decorative (`aria-hidden`): the
 * name is always written next to it. Use `scope` to say whether it stands for the provider or for the lab (docs/AI_ICONS.md).
 */
export function AiMark({ name, size = AiMarkSize.Md, className, ...query }: AiIconQuery & { readonly name: string; readonly size?: AiMarkSize; readonly className?: string }) {
  const look = MARK[size];
  return (
    // the letter of the fallback is drawn by CSS (`data-letter`), so it is not text of the page: a row's text stays the name alone
    <span aria-hidden data-ai-mark data-letter={name.trim().charAt(0)} className={cn("flex shrink-0 items-center justify-center bg-muted font-semibold text-foreground uppercase before:content-[attr(data-letter)] has-[img]:before:content-none", look.tile, className)}>
      <AiIcon {...query} className={look.icon} />
    </span>
  );
}

/** A mark with its name beside it, in one nonwrapping line: the name truncates (`wrap` lets it break instead, for a table cell). */
export function AiLabelled({ name, size = AiMarkSize.Sm, wrap = false, className, children, ...query }: AiIconQuery & { readonly name: string; readonly size?: AiMarkSize; readonly wrap?: boolean; readonly className?: string; readonly children?: ReactNode }) {
  return (
    <span className={cn("inline-flex min-w-0 max-w-full items-center gap-1.5", className)}>
      <AiMark name={name} size={size} {...query} />
      <span className={cn("min-w-0", wrap ? "break-words" : "truncate")}>{children ?? name}</span>
    </span>
  );
}

/** A model address (`provider:model`) as text with its maker's mark, or `empty` when there is none. For the places that show the raw address of a session or an agent. */
export function ModelText({ address, empty = "", size = AiMarkSize.Sm, className }: { readonly address: string | null | undefined; readonly empty?: string; readonly size?: AiMarkSize; readonly className?: string }) {
  return address === null || address === undefined || address === "" ? <>{empty}</> : <AiLabelled name={address} modelId={address} scope={AiIconScope.Lab} size={size} {...(className === undefined ? {} : { className })} />;
}
