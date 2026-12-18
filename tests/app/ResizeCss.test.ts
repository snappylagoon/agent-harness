import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const apps = join(import.meta.dir, "../../apps");
const src = join(apps, readdirSync(apps).find((name) => name.endsWith("-app"))!, "src");
const read = (file: string): string => readFileSync(join(src, file), "utf8");

// Rules of the live resize: the drag path writes widths only; it never changes how a descendant wraps its text, and the titles keep their own single line.
describe("resize CSS", () => {
  test.each(["index.css", "layout/shell-surfaces.css"])("%s: no rule in the drag path sets text-wrap or white-space", (file) => {
    const css = read(file).replace(/\/\*[\s\S]*?\*\//g, "");
    for (const block of css.split("}")) {
      if (/\[data-resizing\]|data-center-/.test(block)) {
        expect(block).not.toMatch(/text-wrap|white-space/);
      }
    }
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
