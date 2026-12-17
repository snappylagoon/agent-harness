import { cn } from "cn";
import type { ReactNode } from "react";

import { aiIconFor } from "./AiIcons";
import type { AiIconQuery } from "./AiIcons";

// The icon files are bundled with the app (Vite turns each into a hashed asset next to the build, or inlines the small ones): no request leaves the app.
const URLS = import.meta.glob("../../assets/ai-icons/*.svg", { eager: true, query: "?url", import: "default" }) as Record<string, string>;
const urlOf = (file: string): string | undefined => URLS[`../../assets/ai-icons/${file}`];

/** Whether an icon exists for the query (the caller keeps its own fallback when it does not). */
export const hasAiIcon = (query: AiIconQuery): boolean => {
  const icon = aiIconFor(query);
  return icon !== null && urlOf(icon.file) !== undefined;
};

/**
 * The icon of a provider, lab or model, or `fallback` when none is known. Decorative (`aria-hidden`) unless a `label` is given. The size comes from
 * `className` (`size-5` by default). A logo that is all black is inverted in the dark theme (the manifest flags it `monochrome`).
 */
export function AiIcon({ label, className, fallback = null, ...query }: AiIconQuery & { readonly label?: string; readonly className?: string; readonly fallback?: ReactNode }) {
  const icon = aiIconFor(query);
  const src = icon === null ? undefined : urlOf(icon.file);
  if (icon === null || src === undefined) {
    return <>{fallback}</>;
  }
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
