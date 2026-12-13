import { MonitorIcon, MoonIcon, SunIcon } from "lucide-react";

import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tip } from "../sidebar/Tip";
import type { TipAlign, TipSide } from "../sidebar/Tip";
import { THEME_CHOICES, isThemeChoice } from "./Theme";
import type { ThemeChoice } from "./Theme";
import { useTheme } from "./ThemeProvider";

// Light, dark or system as one icon button (the icon is the current choice) that opens a small menu of radio items.

const ICON: Readonly<Record<ThemeChoice, typeof SunIcon>> = { light: SunIcon, dark: MoonIcon, system: MonitorIcon };
const LABEL: Readonly<Record<ThemeChoice, string>> = { light: "Light", dark: "Dark", system: "System" };

export function ThemeToggle({ side = "top", align = "end" }: { side?: TipSide; align?: TipAlign }) {
  const { choice, setChoice } = useTheme();
  const Current = ICON[choice];
  return (
    <DropdownMenu>
      <Tip label="Theme" side={side} align={align}>
        <DropdownMenuTrigger
          aria-label="Theme"
          data-theme-choice={choice}
          className="inline-flex size-(--chrome-control-height) shrink-0 items-center justify-center rounded-lg text-muted-foreground outline-none hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-sidebar-ring/50 aria-expanded:bg-sidebar-accent aria-expanded:text-foreground"
        >
          <Current className="size-4" aria-hidden="true" />
        </DropdownMenuTrigger>
      </Tip>
      <DropdownMenuContent side="top" align="end" className="w-36">
        <DropdownMenuRadioGroup
          value={choice}
          onValueChange={(value) => {
            if (isThemeChoice(value)) {
              setChoice(value);
            }
          }}
        >
          {THEME_CHOICES.map((id) => {
            const Icon = ICON[id];
            return (
              <DropdownMenuRadioItem key={id} value={id}>
                <Icon />
                {LABEL[id]}
              </DropdownMenuRadioItem>
            );
          })}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
