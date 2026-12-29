
export const SidebarSide = { Left: "left", Right: "right" } as const;
export type SidebarSide = (typeof SidebarSide)[keyof typeof SidebarSide];

const BAR_X = { [SidebarSide.Left]: 6.5, [SidebarSide.Right]: 15.5 } as const;

export function SidebarToggleIcon({ side, open }: { readonly side: SidebarSide; readonly open: boolean }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" data-slot="sidebar-toggle-icon" data-open={open}>
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <rect x={BAR_X[side]} y="6" width="2" height="12" rx="1" fill="currentColor" stroke="none" className={`[transform-box:fill-box] origin-center transition-transform duration-200 ease-out motion-reduce:transition-none ${open ? "scale-x-[2.5]" : ""}`} />
    </svg>
  );
}

export const sidebarWidthMotion = (open: boolean): string =>
  open
    ? "transition-[width] duration-(--sidebar-open-duration) ease-(--sidebar-open-ease) motion-reduce:transition-none"
    : "transition-[width] duration-(--sidebar-close-duration) ease-(--sidebar-close-ease) motion-reduce:transition-none";

// Hover owns hitbox expansion; useResizeDrag owns capture and cancellation.
export const sidebarResizeHandleClass =
  "absolute inset-y-0 z-20 hidden w-[2px] hover:w-4 touch-none cursor-col-resize outline-none transition-colors after:absolute after:inset-y-0 after:start-1/2 after:w-[2px] after:-translate-x-1/2 hover:after:bg-sidebar-ring focus-visible:after:bg-sidebar-ring sm:flex ltr:-translate-x-1/2 rtl:-translate-x-1/2 [[data-resizing]_&]:after:bg-sidebar-ring";
