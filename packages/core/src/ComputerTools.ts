import { BROWSER_SKILL, BROWSER_TOOL_NAMES } from "./BrowserTools";

export const COMPUTER_SKILL = "computer-use";
export const COMPUTER_TOOL_NAMES = ["computer_apps", "computer_attach", "computer_snapshot", "computer_click", "computer_type", "computer_key", "computer_screenshot", "computer_close"] as const;
export const SKILL_TURN_TOOLS: Readonly<Record<string, readonly string[]>> = { [BROWSER_SKILL]: BROWSER_TOOL_NAMES, [COMPUTER_SKILL]: COMPUTER_TOOL_NAMES };
