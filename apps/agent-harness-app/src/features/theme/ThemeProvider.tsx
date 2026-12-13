import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";

import { applyTheme, readTheme, saveTheme } from "./Theme";
import type { ResolvedTheme, ThemeChoice } from "./Theme";

// The theme as React state: `choice` is what the person picked (light, dark or system), `resolved` is what is shown. While the choice is
// "system" the class follows the operating system when it changes.

type ThemeState = { readonly choice: ThemeChoice; readonly resolved: ResolvedTheme; readonly setChoice: (choice: ThemeChoice) => void };

const ThemeContext = createContext<ThemeState | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [choice, setChoiceState] = useState<ThemeChoice>(readTheme);
  const [resolved, setResolved] = useState<ResolvedTheme>(() => applyTheme(choice));

  useEffect(() => {
    setResolved(applyTheme(choice));
    if (choice !== "system" || typeof window.matchMedia !== "function") {
      return undefined;
    }
    const query = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => setResolved(applyTheme("system"));
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, [choice]);

  const setChoice = useCallback((next: ThemeChoice) => {
    saveTheme(next);
    setChoiceState(next);
  }, []);
  const value = useMemo(() => ({ choice, resolved, setChoice }), [choice, resolved, setChoice]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeState {
  const state = useContext(ThemeContext);
  if (state === null) {
    throw new Error("useTheme needs a ThemeProvider");
  }
  return state;
}
