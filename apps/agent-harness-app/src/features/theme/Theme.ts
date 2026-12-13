// The theme: light, dark, or follow the system (the default). The choice is kept in the window's local storage, behind try/catch (a blocked
// storage keeps the default), and applied as a class on the root element: shadcn's tokens in `index.css` are written for `.dark`.
// `public/theme-init.js` repeats `THEME_KEY` and the three steps below as a classic script, so the class is on the page before the first paint.

export type ThemeChoice = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

export const THEME_KEY = "agent-harness-theme";
export const THEME_CHOICES: readonly ThemeChoice[] = ["light", "dark", "system"];

export const isThemeChoice = (value: unknown): value is ThemeChoice => THEME_CHOICES.includes(value as ThemeChoice);

export function readTheme(): ThemeChoice {
  try {
    const stored = window.localStorage.getItem(THEME_KEY);
    return isThemeChoice(stored) ? stored : "system";
  } catch {
    return "system";
  }
}

export function saveTheme(choice: ThemeChoice): void {
  try {
    window.localStorage.setItem(THEME_KEY, choice);
  } catch {
    // A blocked storage: the choice lasts until the window closes.
  }
}

export function systemPrefersDark(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-color-scheme: dark)").matches;
}

export const resolveTheme = (choice: ThemeChoice, prefersDark: boolean): ResolvedTheme => (choice === "system" ? (prefersDark ? "dark" : "light") : choice);

/** Puts the class (`light` or `dark`) and the `color-scheme` on the root element; returns what it applied. */
export function applyTheme(choice: ThemeChoice): ResolvedTheme {
  const resolved = resolveTheme(choice, systemPrefersDark());
  const root = document.documentElement;
  root.classList.remove("light", "dark");
  root.classList.add(resolved);
  root.style.colorScheme = resolved;
  return resolved;
}
