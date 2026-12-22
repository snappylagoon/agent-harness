import type { ReactNode } from "react";

/** Stays at the bottom of the settings page while it scrolls, so Save is never a scroll away. It covers the page's bottom padding and fades into the content above. */
export function SettingsFooter({ children }: { children: ReactNode }) {
  return (
    <div data-slot="settings-footer" className="sticky -bottom-6 z-20 -mx-1 -mb-6 mt-2 flex items-center gap-3 bg-background px-1 pb-6 pt-3">
      <div aria-hidden data-slot="settings-footer-feather" className="pointer-events-none absolute inset-x-0 bottom-full h-4 bg-gradient-to-t from-background to-transparent" />
      {children}
    </div>
  );
}
