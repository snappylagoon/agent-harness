import { describe, expect, test } from "bun:test";
import { assessAction, gateErrorVerdict, GateRule, parseKeyCombo, type GateInput, type GateVerdict } from "../../packages/host/src/computer/Gate";

const terminal = { processName: "WindowsTerminal.exe", title: "Terminal" };
const notepad = { processName: "notepad.exe", title: "notes.txt - Notepad" };

describe("the computer action gate, rules 1 and 2", () => {
  test.each<[string, GateInput, GateVerdict["verdict"], string | null]>([
    ["shell command in a terminal", { kind: "type", text: "rm -rf /tmp/x", window: terminal }, "deny", GateRule.HardDenyShellInTerminal],
    ["shell syntax in a terminal", { kind: "type", text: "echo hi && dir", window: { processName: "cmd" } }, "deny", GateRule.HardDenyShellInTerminal],
    ["shell command in a window known only by its title", { kind: "type", text: "curl http://x", window: { title: "Windows PowerShell" } }, "deny", GateRule.HardDenyShellInTerminal],
    ["Alt+F4", { kind: "key", key: "Alt+F4", window: notepad }, "deny", GateRule.HardDenyDestructiveCombo],
    ["Ctrl+Alt+Del", { kind: "key", key: "Ctrl+Alt+Del" }, "deny", GateRule.HardDenyDestructiveCombo],
    ["Win+R", { kind: "key", key: "Win+R" }, "deny", GateRule.HardDenyDestructiveCombo],
    ["Ctrl+Shift+Esc", { kind: "key", key: "Ctrl+Shift+Escape" }, "deny", GateRule.HardDenyDestructiveCombo],
    ["Win+L", { kind: "key", key: "Meta+L" }, "deny", GateRule.HardDenyDestructiveCombo],
    ["a key combo outside the safe list", { kind: "key", key: "Ctrl+W" }, "confirm", GateRule.ConfirmKeyCombo],
    ["a Win combo", { kind: "key", key: "Win+D" }, "confirm", GateRule.ConfirmKeyCombo],
    ["Enter", { kind: "key", key: "Enter" }, "confirm", GateRule.ConfirmLineBreak],
    ["text with a line break", { kind: "type", text: "hello\nworld", window: notepad }, "confirm", GateRule.ConfirmLineBreak],
    ["a click on Send", { kind: "click", element: { role: "button", name: "Send" } }, "confirm", GateRule.ConfirmNameFloor],
    ["a click on a name with a floor word inside", { kind: "click", element: { role: "button", name: "Confirm purchase" } }, "confirm", GateRule.ConfirmNameFloor],
    ["a plain click on a neutral button", { kind: "click", element: { role: "button", name: "Bold" } }, "allow", null],
    ["a name that only contains a floor word in a longer word", { kind: "click", element: { role: "button", name: "Payload" } }, "allow", null],
    ["ordinary text in a notepad window", { kind: "type", text: "meeting at noon", window: notepad }, "allow", null],
    ["a safe combo", { kind: "key", key: "Ctrl+C" }, "allow", null],
    ["a shifted letter", { kind: "key", key: "Shift+A" }, "allow", null],
    ["a snapshot", { kind: "snapshot" }, "allow", null],
  ])("%s", (_name, input, verdict, rule) => {
    const result = assessAction(input);
    expect(result.verdict).toBe(verdict);
    if (result.verdict !== "allow") {
      expect(String(result.rule)).toBe(String(rule));
      expect(result.text).toContain(String(rule)); // the refusal names its rule and never implies success
      expect(result.text).toContain("was not done");
    }
  });

  test("a key combo parses to sorted modifiers and a canonical key", () => {
    expect(parseKeyCombo("Ctrl+Alt+Del")).toEqual({ modifiers: ["alt", "ctrl"], key: "delete" });
  });

  test.each<[string, GateVerdict]>([
    ["a confirm", assessAction({ kind: "key", key: "Ctrl+W" })],
    ["a deny", assessAction({ kind: "key", key: "Alt+F4" })],
    ["a gate error", gateErrorVerdict()],
  ])("%s refusal text names the rule and tells what the person can do", (_name, result) => {
    expect(result.verdict).not.toBe("allow");
    if (result.verdict === "allow") return;
    expect(result.text).toContain(result.rule);
    expect(result.text.toLowerCase()).toContain("the person can");
  });

  test("a gate error is a deny and is not an allow", () => {
    expect(gateErrorVerdict()).toMatchObject({ verdict: "deny", rule: GateRule.DenyGateError });
  });
});
