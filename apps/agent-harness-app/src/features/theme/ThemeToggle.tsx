import { MonitorIcon, MoonIcon, SunIcon } from "lucide-react";

import { DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from "@/components/ui/dropdown-menu";
import { THEME_CHOICES, isThemeChoice } from "./Theme";
import type { ThemeChoice } from "./Theme";
import { useTheme } from "./ThemeProvider";

const ICON: Readonly<Record<ThemeChoice, typeof SunIcon>> = { light: SunIcon, dark: MoonIcon, system: MonitorIcon };
const LABEL: Readonly<Record<ThemeChoice, string>> = { light: "Light", dark: "Dark", system: "System" };

export function ThemeMenuItem() {
  const { choice, setChoice } = useTheme();
  const Current = ICON[choice];
  return <DropdownMenuSub>
    <DropdownMenuSubTrigger data-theme-choice={choice}><Current aria-hidden="true" />Theme</DropdownMenuSubTrigger>
    <DropdownMenuSubContent className="w-36">
      <DropdownMenuRadioGroup value={choice} onValueChange={(value) => { if (isThemeChoice(value)) setChoice(value); }}>
        {THEME_CHOICES.map((id) => {
          const Icon = ICON[id];
          return <DropdownMenuRadioItem key={id} value={id}><Icon />{LABEL[id]}</DropdownMenuRadioItem>;
        })}
      </DropdownMenuRadioGroup>
    </DropdownMenuSubContent>
  </DropdownMenuSub>;
}
