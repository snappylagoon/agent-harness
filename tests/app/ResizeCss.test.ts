import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const apps = join(import.meta.dir, "../../apps");
const src = join(apps, readdirSync(apps).find((name) => name.endsWith("-app"))!, "src");
const read = (file: string): string => readFileSync(join(src, file), "utf8");

// Rules of the live resize: the drag path writes widths only; it never changes how a descendant wraps its text, and the titles keep their own single line.
describe("resize CSS", () => {
  test.each(["index.css", "layout/shell-surfaces.css", "features/layout/dock-theme.css", "screens/chat/chat-chrome.css"])("%s: no rule in the drag path sets text-wrap or white-space", (file) => {
    const css = read(file).replace(/\/\*[\s\S]*?\*\//g, "");
    for (const block of css.split("}")) {
      if (/\[data-resizing\]|data-center-/.test(block)) {
        expect(block).not.toMatch(/text-wrap|white-space/);
      }
    }
  });

  // The fade masks pause for the drag only: the resizing rules sit under the attribute, the rest rule keeps its mask.
  const blocks = (file: string): { selector: string; body: string }[] =>
    read(file)
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split("}")
      .map((block) => block.split("{"))
      .filter((parts) => parts.length === 2)
      .map(([selector, body]) => ({ selector: selector!.trim(), body: body! }));

  test.each([
    ["features/layout/dock-theme.css", /animation: none;[\s\S]*mask-image: none;/],
    ["screens/chat/chat-chrome.css", /mask-image: none !important/],
  ])("%s: the rule under data-resizing switches the fade off", (file, expected) => {
    const resizing = blocks(file).filter((block) => block.selector.includes("[data-resizing]"));
    expect(resizing.length).toBeGreaterThan(0);
    for (const block of resizing) expect(block.body).toMatch(expected);
  });

  test("the rest rule of the tab strip keeps its feather and does not mention data-resizing", () => {
    const rest = blocks("features/layout/dock-theme.css").filter((block) => block.selector.startsWith(".dock-theme .dv-tabs-container,"));
    expect(rest).toHaveLength(1);
    expect(rest[0]!.selector).not.toContain("data-resizing");
    expect(rest[0]!.body).toMatch(/mask-image: linear-gradient/);
    expect(rest[0]!.body).toMatch(/animation: tab-strip-feather/);
  });

  test("the center freeze is gone from the CSS", () => {
    expect(read("index.css")).not.toMatch(/data-center|center-frozen/);
  });

  test("a dock tab and its title stay on one line with an ellipsis", () => {
    const css = read("components/ui/tab-look.css");
    expect(css).toMatch(/\.dock-theme \.dv-tab \{[^}]*white-space: nowrap/);
    expect(css).toMatch(/\.dock-theme \.dv-default-tab-content \{[^}]*white-space: nowrap[^}]*text-overflow: ellipsis/);
  });

  test("the session title in the chat header is nowrap, min-w-0 and truncated", () => {
    expect(read("features/sessions/SessionPicker.tsx")).toContain(`<span className="min-w-0 truncate whitespace-nowrap">{title}</span>`);
  });
});
