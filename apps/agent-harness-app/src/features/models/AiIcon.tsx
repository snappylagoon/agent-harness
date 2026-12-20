import { cn } from "cn";
import { SparkleIcon } from "lucide-react";
import type { ReactNode } from "react";

import { AiIconScope, aiIconFor } from "./AiIcons";
import type { AiIconQuery } from "./AiIcons";

const urlOf = (file: string): string => new URL(`../../assets/ai-icons/${file}`, import.meta.url).href;

export const hasAiIcon = (query: AiIconQuery): boolean => {
  const icon = aiIconFor(query);
  return icon !== null;
};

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

export const AiMarkSize = { Sm: "sm", Md: "md" } as const;
export type AiMarkSize = (typeof AiMarkSize)[keyof typeof AiMarkSize];
const MARK: Readonly<Record<AiMarkSize, { readonly tile: string; readonly icon: string }>> = {
  sm: { tile: "size-4 rounded text-[0.55rem]", icon: "size-3" },
  md: { tile: "size-5 rounded-md text-[0.65rem]", icon: "size-3.5" },
};

export function AiMark({ name: _name, size = AiMarkSize.Md, className, ...query }: AiIconQuery & { readonly name: string; readonly size?: AiMarkSize; readonly className?: string }) {
  const look = MARK[size];
  return (
        <span aria-hidden data-ai-mark className={cn("flex shrink-0 items-center justify-center bg-muted text-muted-foreground", look.tile, className)}>
      <AiIcon {...query} className={look.icon} fallback={<SparkleIcon aria-hidden data-ai-default className={look.icon} />} />
    </span>
  );
}

export function AiLabelled({ name, size = AiMarkSize.Sm, wrap = false, className, children, ...query }: AiIconQuery & { readonly name: string; readonly size?: AiMarkSize; readonly wrap?: boolean; readonly className?: string; readonly children?: ReactNode }) {
  return (
    <span className={cn("inline-flex min-w-0 max-w-full items-center gap-1.5", className)}>
      <AiMark name={name} size={size} {...query} />
      <span className={cn("min-w-0", wrap ? "break-words" : "truncate")}>{children ?? name}</span>
    </span>
  );
}

export function ModelText({ address, empty = "", size = AiMarkSize.Sm, className }: { readonly address: string | null | undefined; readonly empty?: string; readonly size?: AiMarkSize; readonly className?: string }) {
  return address === null || address === undefined || address === "" ? <>{empty}</> : <AiLabelled name={address} modelId={address} scope={AiIconScope.Lab} size={size} {...(className === undefined ? {} : { className })} />;
}
