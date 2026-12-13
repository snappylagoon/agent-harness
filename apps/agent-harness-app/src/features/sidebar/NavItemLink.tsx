import type { ReactNode } from "react";

import { Link } from "../../router/Router";
import type { SlotPosition } from "../../slots/Slots";
import { edgeAlign } from "./EdgeAlign";
import { Tip } from "./Tip";

// One icon button of the sidebar's bar, for the route table's entries (`RouteNav.tsx`) and the manifest's (`slots/Manifest.tsx`) alike: a Link
// when it goes to an app route, a button when it does something else (open an address outside the app). `aria-current="page"` marks the open screen.

const LOOK =
  "relative inline-flex size-(--chrome-control-height) shrink-0 items-center justify-center rounded-lg text-muted-foreground outline-none hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-sidebar-ring/50 aria-[current=page]:bg-sidebar-accent aria-[current=page]:text-foreground";

export type NavItemLinkProps = {
  readonly label: string;
  readonly icon: ReactNode;
  readonly position: SlotPosition;
  readonly active: boolean;
  /** An app path: the item is a link. */
  readonly to?: string;
  /** Otherwise: what the button does. */
  readonly onPress?: () => void;
  /** Drawn on the icon (a count, a dot). */
  readonly badge?: ReactNode;
};

export function NavItemLink({ label, icon, position, active, to, onPress, badge }: NavItemLinkProps) {
  const inner = (
    <>
      {icon}
      {badge === undefined ? null : <span className="absolute -top-1 -right-1 [&>*]:h-4 [&>*]:min-w-4 [&>*]:px-1 [&>*]:text-[0.625rem]">{badge}</span>}
    </>
  );
  return (
    <Tip label={label} side="top" align={edgeAlign(position.index, position.count)}>
      {to === undefined ? (
        <button type="button" aria-label={label} className={LOOK} onClick={onPress}>
          {inner}
        </button>
      ) : (
        <Link to={to} aria-label={label} aria-current={active ? "page" : undefined} className={LOOK}>
          {inner}
        </Link>
      )}
    </Tip>
  );
}
