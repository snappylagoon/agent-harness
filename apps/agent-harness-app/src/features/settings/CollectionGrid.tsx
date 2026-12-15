import type { ComponentProps, MouseEvent, ReactNode } from "react";

import { cn } from "cn";

import { rowActivates } from "./RowActivation";

// The card grid of a settings collection (docs/APP.md, "Settings collections"): only the chrome is shared, each page draws what is in its cards.

/** The grid: columns of at least `minRem` that fill the width. */
export function CollectionGrid({ minRem = 18, className, style, ...props }: ComponentProps<"ul"> & { readonly minRem?: number }) {
  return <ul data-slot="collection-grid" className={cn("grid gap-3", className)} style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${minRem}rem, 1fr))`, ...style }} {...props} />;
}

/** One card. `onActivate` (opt-in) opens it on a click anywhere on it except a link, button or field inside (`rowActivates`); the card is no tab stop, its name link or button is. */
export function CollectionCard({ onActivate, onClick, className, children, ...props }: Omit<ComponentProps<"li">, "children"> & { readonly onActivate?: (event: MouseEvent<HTMLLIElement>) => void; readonly children: ReactNode }) {
  return (
    <li
      data-slot="collection-card"
      data-activatable={onActivate === undefined ? undefined : ""}
      className={cn("flex flex-col gap-2 rounded-md border p-3 focus-within:ring-2 focus-within:ring-ring/50", onActivate !== undefined && "cursor-pointer hover:bg-muted/50", className)}
      onClick={onActivate === undefined ? onClick : (event) => {
        onClick?.(event);
        if (rowActivates(event)) {
          onActivate(event);
        }
      }}
      {...props}
    >
      {children}
    </li>
  );
}
