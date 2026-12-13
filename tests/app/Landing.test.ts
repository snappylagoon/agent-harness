import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { RECENT_SESSIONS, recentSessions } from "@agent-harness/app/screens/sessions/Recent";

// The logic of the new-session landing as tables: which sessions are offered, and the shimmer of its title in the stylesheet (happy-dom
// loads no stylesheet, so the CSS is read as text).

const css = readFileSync(join(dirname(Bun.resolveSync("@agent-harness/app/App", import.meta.dir)), "index.css"), "utf8");
const at = (iso: string) => ({ updatedAt: iso });

describe("recentSessions", () => {
  test.each([
    ["latest activity first", [at("2026-01-01T00:00:00Z"), at("2026-03-01T00:00:00Z"), at("2026-02-01T00:00:00Z")], 3, ["2026-03-01T00:00:00Z", "2026-02-01T00:00:00Z", "2026-01-01T00:00:00Z"]],
    ["cut to the limit", [at("2026-01-01T00:00:00Z"), at("2026-03-01T00:00:00Z"), at("2026-02-01T00:00:00Z")], 2, ["2026-03-01T00:00:00Z", "2026-02-01T00:00:00Z"]],
    ["nothing", [], RECENT_SESSIONS, []],
  ])("%s", (_name, rows, limit, expected) => {
    expect(recentSessions(rows, limit).map((row) => row.updatedAt)).toEqual(expected);
  });

  test("the input is not reordered", () => {
    const rows = [at("2026-01-01T00:00:00Z"), at("2026-03-01T00:00:00Z")];
    recentSessions(rows);
    expect(rows[0]!.updatedAt).toBe("2026-01-01T00:00:00Z");
  });
});

describe("the shimmer of the landing's title", () => {
  test("it sweeps a clipped gradient with a keyframes animation", () => {
    expect(css).toMatch(/\.shimmer-text\s*\{[^}]*background-clip:\s*text[^}]*animation:\s*shimmer-sweep/);
    expect(css).toMatch(/@keyframes shimmer-sweep\s*\{\s*from\s*\{\s*background-position:\s*100% 0;\s*\}\s*to\s*\{\s*background-position:\s*0% 0;/); // 100% to 0%: left to right
  });

  test("the line box has room for the descenders (the clip is the padding box)", () => {
    const block = css.match(/\.shimmer-text\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(block).toMatch(/padding-block:\s*0\.\d+em/);
    expect(block).toMatch(/line-height:\s*1\.[2-9]/);
  });

  test("reduced motion turns the animation off and leaves plain text", () => {
    const block = css.match(/@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.shimmer-text\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(block).toContain("animation: none");
    expect(block).toContain("color: var(--foreground)");
  });
});
