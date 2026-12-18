import { ComputerActionKind } from "@agent-harness/core";

/**
 * The action gate of computer use (docs/specs/2026-12-17-computer-use-plan.md, section 6), rules 1 and 2: hard deny and always-confirm. Rule 3, the optional decider, is in Decider.ts and runs only after this gate allowed.
 * Pure: no state, no clock, no OS call.
 *
 * Verdicts: allow (the action goes on), confirm (the person must approve this action; c1 surfaces it as a refusal), deny (never runs).
 */

/** The named rules. A refusal text names its rule. */
export const GateRule = {
  HardDenyShellInTerminal: "hard_deny_shell_in_terminal",
  HardDenyDestructiveCombo: "hard_deny_destructive_combo",
  ConfirmKeyCombo: "confirm_key_combo",
  ConfirmLineBreak: "confirm_line_break",
  ConfirmNameFloor: "confirm_name_floor",
  /** Rule 3, the optional decider, did not answer "low risk, step done" (see Decider.ts). */
  ConfirmDecider: "confirm_decider",
  /** The gate itself failed (it threw): the action is denied, never allowed. */
  DenyGateError: "deny_gate_error",
} as const;
export type GateRuleName = (typeof GateRule)[keyof typeof GateRule];

/** What the gate looks at. Every field of the target is optional: an unknown value never makes an action pass a rule it would fail. */
export interface GateInput {
  readonly kind: string;
  /** The text of a `type` action. */
  readonly text?: string;
  /** The key of a `key` action, for example `Ctrl+C`. */
  readonly key?: string;
  readonly window?: { readonly processName?: string; readonly title?: string };
  /** The element a click or type names, from the last snapshot. */
  readonly element?: { readonly role?: string; readonly name?: string };
}

export type GateVerdict =
  | { readonly verdict: "allow" }
  | { readonly verdict: "confirm"; readonly rule: GateRuleName; readonly text: string }
  | { readonly verdict: "deny"; readonly rule: GateRuleName; readonly text: string };

/** The one home of the word tables. */
export const GATE_WORDS = {
  /** Process names (without `.exe`) of windows that run a shell. */
  terminalProcesses: ["cmd", "powershell", "powershell_ise", "pwsh", "wt", "windowsterminal", "bash", "mintty", "conhost", "wsl", "sh", "zsh"],
  /** Title words that mark a terminal when the process name is not known. */
  terminalTitle: /\b(cmd\.exe|command prompt|powershell|pwsh|windows terminal|bash|mintty)\b/i,
  /** A text that starts with one of these words is a shell command. */
  shellCommands: ["rm", "del", "erase", "rmdir", "rd", "format", "curl", "wget", "iex", "invoke-expression", "invoke-webrequest", "sudo", "reg", "shutdown", "taskkill", "net", "netsh", "chmod", "chown", "dd", "mkfs", "diskpart", "powershell", "pwsh", "cmd", "bash", "sh", "start", "git", "npm", "bun", "pip", "python", "node"],
  /** Shell syntax that chains, pipes, redirects or substitutes. */
  shellSyntax: /(\|\||&&|[|;`]|>>?|\$\(|\$\{|%[A-Za-z_]+%)/,
  /** Key combos that are never sent, as sorted modifiers plus the key. */
  destructiveCombos: ["alt+f4", "alt+ctrl+delete", "win+r", "win+l", "ctrl+shift+esc"],
  /** Combos with Ctrl, Alt or Win that stay allowed. */
  safeCombos: ["ctrl+a", "ctrl+c", "ctrl+v", "ctrl+x", "ctrl+z", "ctrl+y", "ctrl+f"],
  /** Element names (whole words, case-insensitive) that send, spend or destroy. */
  nameFloor: ["send", "submit", "delete", "pay", "purchase", "confirm", "buy", "remove", "transfer"],
} as const;

const MODIFIERS: Readonly<Record<string, string>> = { ctrl: "ctrl", control: "ctrl", alt: "alt", win: "win", windows: "win", meta: "win", super: "win", cmd: "win", shift: "shift" };
const KEY_ALIASES: Readonly<Record<string, string>> = { del: "delete", escape: "esc", return: "enter" };

/** `Ctrl+Alt+Del` becomes { modifiers: ["alt", "ctrl"], key: "delete" }. */
export function parseKeyCombo(key: string): { readonly modifiers: readonly string[]; readonly key: string } {
  const parts = key.split("+").map(part => part.trim().toLowerCase()).filter(part => part.length > 0);
  const last = parts.pop() ?? "";
  const modifiers = new Set<string>();
  for (const part of parts) { const mapped = MODIFIERS[part]; if (mapped !== undefined) modifiers.add(mapped); }
  return { modifiers: [...modifiers].sort(), key: KEY_ALIASES[last] ?? last };
}
const comboId = (combo: { readonly modifiers: readonly string[]; readonly key: string }) => [...combo.modifiers, combo.key].join("+");

const isTerminal = (window: GateInput["window"]): boolean => {
  const name = window?.processName?.toLowerCase().replace(/\.exe$/, "");
  if (name !== undefined && name.length > 0) return GATE_WORDS.terminalProcesses.includes(name as never);
  return window?.title !== undefined && GATE_WORDS.terminalTitle.test(window.title);
};
const looksLikeShell = (text: string): boolean => {
  const first = text.trimStart().split(/\s+/, 1)[0]?.toLowerCase() ?? "";
  return GATE_WORDS.shellCommands.includes(first as never) || GATE_WORDS.shellSyntax.test(text);
};
const NAME_FLOOR = new RegExp(`(?<![\\p{L}\\p{N}])(${GATE_WORDS.nameFloor.join("|")})(?![\\p{L}\\p{N}])`, "iu");

const deny = (rule: GateRuleName, what: string): GateVerdict => ({ verdict: "deny", rule, text: `rule ${rule}: ${what} was not done. The person can type it in the window themselves.` });
export const confirm = (rule: GateRuleName, what: string): GateVerdict => ({ verdict: "confirm", rule, text: `rule ${rule}: ${what} was not done. It needs the person to approve this action; the person can do it in the window themselves.` });

/** The verdict when the gate could not read its input or crashed: fail closed. */
export const gateErrorVerdict = (): GateVerdict => deny(GateRule.DenyGateError, "this action (the gate could not check it)");

/** Rules 1 (hard deny) before rule 2 (always confirm). The first rule that matches wins; no match is allow. */
export function assessAction(input: GateInput): GateVerdict {
  if (input.kind === ComputerActionKind.Type && input.text !== undefined) {
    if (isTerminal(input.window) && looksLikeShell(input.text)) return deny(GateRule.HardDenyShellInTerminal, "typing a shell command into a terminal window");
    if (/[\r\n]/.test(input.text)) return confirm(GateRule.ConfirmLineBreak, "typing text with a line break (it would send)");
  }
  if (input.kind === ComputerActionKind.Key && input.key !== undefined) {
    const combo = parseKeyCombo(input.key);
    if (GATE_WORDS.destructiveCombos.includes(comboId(combo) as never)) return deny(GateRule.HardDenyDestructiveCombo, `the key combination ${input.key}`);
    const guarded = combo.modifiers.some(modifier => modifier !== "shift");
    if (guarded && !GATE_WORDS.safeCombos.includes(comboId(combo) as never)) return confirm(GateRule.ConfirmKeyCombo, `the key combination ${input.key}`);
    if (combo.key === "enter") return confirm(GateRule.ConfirmLineBreak, "the Enter key (it would send)");
  }
  if (input.kind === ComputerActionKind.Click && input.element?.name !== undefined && NAME_FLOOR.test(input.element.name)) return confirm(GateRule.ConfirmNameFloor, `a click on "${input.element.name}"`);
  return { verdict: "allow" };
}
