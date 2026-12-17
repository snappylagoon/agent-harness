import { MenuIcon, PowerIcon } from "lucide-react";
import { useMemo } from "react";

import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { WindowApi } from "../../native/WindowApi";
import { tauriWindowApi } from "../../native/WindowApi";

export const APP_MENU_TEXT = { trigger: "Application menu", quit: "Quit Agent Harness" } as const;

/**
 * What the native "File" menu held, now that the window has no menu bar: one "..." button with the same items. Today the menu has one item, Quit, which sends the
 * event the tray's Quit sends (the managed quit path then runs). It has no shortcut, so nothing else changes. Without Tauri it draws nothing.
 */
export function AppMenu({ api: given, className }: { api?: WindowApi | null; className?: string }) {
  const api = useMemo(() => (given === undefined ? tauriWindowApi() : given), [given]);
  if (api === null) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button type="button" variant="ghost" size="icon-sm" aria-label={APP_MENU_TEXT.trigger} title={APP_MENU_TEXT.trigger} data-app-menu className={className} />}>
        <MenuIcon aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="right" className="w-52">
        <DropdownMenuItem onClick={() => void api.quit().catch(() => undefined)}>
          <PowerIcon aria-hidden="true" />
          {APP_MENU_TEXT.quit}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
