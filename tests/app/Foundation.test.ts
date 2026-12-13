import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { AgentError } from "@agent-harness/client-sdk";
import { toolLine, reasoningLine } from "@agent-harness/app/features/chat/Adapter";
import { placesOf, sessionSearchText } from "@agent-harness/app/features/palette/Palette";
import { THEME_CHOICES, THEME_KEY, isThemeChoice, resolveTheme } from "@agent-harness/app/features/theme/Theme";
import type { ToolStatus, ToolView } from "@agent-harness/app/feed/Reducer";
import { errorMessage } from "@agent-harness/app/lib/Toast";
import type { RouteDef } from "@agent-harness/app/router/Router";

// The logic under the UI foundation as tables: the error to toast text, the theme, the palette's places and the chat adapter. The DOM side is FoundationUi.tsx.

const fail = (code: string, message = "boom", status: number | null = null) => new AgentError({ code, message, status });

describe("errorMessage (what a toast says)", () => {
  test.each([
    ["a coded failure keeps the host's message", fail("session_busy", "The session is busy."), "The session is busy."],
    ["the network", fail("network_error"), "The engine cannot be reached. Check that it is running."],
    ["a silent socket", fail("heartbeat_timeout"), "The connection to the engine went quiet."],
    ["a rejected token by code", fail("unauthenticated"), "The engine did not accept this window's token."],
    ["a rejected token by status", fail("whatever", "x", 401), "The engine did not accept this window's token."],
    ["a refusal by scope", fail("token_scope_forbidden"), "You are not allowed to do that."],
    ["a refusal by suffix", fail("memory_forbidden"), "You are not allowed to do that."],
    ["a missing thing", fail("file_not_found"), "That item no longer exists."],
    ["a canceled call says nothing", fail("aborted"), null],
    ["a plain error", new Error("plain"), "plain"],
    ["a thrown string", "text", "text"],
  ])("%s", (_name, error, expected) => {
    expect(errorMessage(error)).toBe(expected);
  });
});

describe("theme", () => {
  test.each([
    ["light", true, "light"],
    ["dark", false, "dark"],
    ["system", true, "dark"],
    ["system", false, "light"],
  ] as const)("%s with a system that prefers dark=%p shows %s", (choice, prefersDark, shown) => {
    expect(resolveTheme(choice, prefersDark)).toBe(shown);
  });

  test("only the three choices are accepted", () => {
    expect(THEME_CHOICES.every(isThemeChoice)).toBe(true);
    expect([null, "", "blue", 3].some(isThemeChoice)).toBe(false);
  });

  test("the no-flash script uses the same key and choices as the app", () => {
    const script = readFileSync(join(dirname(dirname(Bun.resolveSync("@agent-harness/app/App", import.meta.dir))), "public", "theme-init.js"), "utf8");
    expect(script).toContain(`"${THEME_KEY}"`);
    for (const choice of THEME_CHOICES) {
      expect(script).toContain(`"${choice}"`);
    }
  });
});

describe("palette places", () => {
  const route = (id: string, order: number | null): RouteDef => ({ id, path: `/${id}`, title: id, element: () => null, ...(order === null ? {} : { nav: { label: id.toUpperCase(), order } }) });

  test("one place per route with a sidebar entry, in sidebar order", () => {
    expect(placesOf([route("b", 20), route("detail", null), route("a", 10)])).toEqual([
      { id: "a", label: "A", path: "/a" },
      { id: "b", label: "B", path: "/b" },
    ]);
  });

  test("a session is found by title or by id; an untitled one by its fallback name", () => {
    expect(sessionSearchText({ id: "s1", title: "Budget" })).toBe("Budget s1");
    expect(sessionSearchText({ id: "s2", title: null })).toBe("Untitled session s2");
  });
});

describe("chat adapter", () => {
  const tool = (status: ToolStatus): ToolView => ({ callId: "c", toolUseId: "u", name: "read_note", input: {}, status, output: null, isError: false, askId: null, access: null, decidedBy: null, reason: null });

  test.each([
    ["pending", "pending", "Queued read_note"],
    ["awaiting_approval", "pending", "Waiting for approval: read_note"],
    ["running", "running", "Running read_note"],
    ["succeeded", undefined, "Ran read_note"],
    ["failed", "error", "Failed to run read_note"],
    ["denied", "error", "Denied read_note"],
  ] as const)("a %s tool call is a %s line titled %p", (status, line, title) => {
    expect(toolLine(tool(status))).toEqual({ status: line, title });
  });

  test("reasoning runs while the turn is live and reads Thought after", () => {
    expect(reasoningLine(true)).toEqual({ status: "running", title: "Thinking" });
    expect(reasoningLine(false)).toEqual({ status: undefined, title: "Thought" });
  });
});
