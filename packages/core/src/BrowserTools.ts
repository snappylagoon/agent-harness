/** The skill that teaches the visible browser, and the turn tools it brings (the keys of `browserToolDescriptions` in the host; a test keeps the two in step). */
export const BROWSER_SKILL = "browser-requests";
export const BROWSER_TOOL_NAMES = ["browser_open", "browser_navigate", "browser_snapshot", "browser_click", "browser_type", "browser_screenshot", "browser_capture_get", "browser_close"] as const;
/** The turn tools a skill brings to an agent that lists tools by name: having the skill is enough to call them. */
export const SKILL_TURN_TOOLS: Readonly<Record<string, readonly string[]>> = { [BROWSER_SKILL]: BROWSER_TOOL_NAMES };
