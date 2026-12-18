import { BROWSER_SKILL, BROWSER_TOOL_NAMES } from "./BrowserTools";

/** The skill that teaches the granted desktop window, and the turn tools it brings (the keys of the computer tool descriptions of the plugin; a test keeps the two in step). */
export const COMPUTER_SKILL = "computer-requests";
export const COMPUTER_TOOL_NAMES = ["computer_apps", "computer_attach", "computer_snapshot", "computer_click", "computer_type", "computer_key", "computer_screenshot", "computer_close"] as const;
/** The turn tools a skill brings to an agent that lists tools by name: having the skill is enough to call them. */
export const SKILL_TURN_TOOLS: Readonly<Record<string, readonly string[]>> = { [BROWSER_SKILL]: BROWSER_TOOL_NAMES, [COMPUTER_SKILL]: COMPUTER_TOOL_NAMES };
