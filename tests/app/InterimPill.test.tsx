import { afterEach, describe, expect, test } from "bun:test";

import { InterimPill, interimTail, INTERIM_PILL_MAX_CHARS } from "@agent-harness/app/features/dictation/InterimPill";
import { cleanup, render } from "./Dom";

afterEach(cleanup);

describe("interimTail", () => {
  test.each([
    ["short text stays", "hello there", "hello there"],
    ["blanks collapse", "  a \n b  ", "a b"],
    ["empty stays empty", "   ", ""],
  ])("%s", (_n, input, expected) => expect(interimTail(input)).toBe(expected));

  test("long text keeps the END behind an ellipsis", () => {
    const text = `${"x".repeat(200)} the end`;
    const out = interimTail(text);
    expect(out.startsWith("\u2026")).toBe(true);
    expect(out.endsWith("the end")).toBe(true);
    expect(out.length).toBeLessThanOrEqual(INTERIM_PILL_MAX_CHARS + 1);
  });
});

describe("InterimPill", () => {
  test("empty text renders nothing", () => {
    const view = render(<InterimPill text="" />);
    expect(view.queryByTestId("dictation-interim")).toBeNull();
  });

  test("text renders as a polite status", () => {
    const view = render(<InterimPill text="hel" />);
    const pill = view.getByTestId("dictation-interim");
    expect(pill.textContent).toBe("hel");
    expect(pill.getAttribute("aria-live")).toBe("polite");
  });
});
