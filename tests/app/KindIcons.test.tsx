import { afterEach, describe, expect, test } from "bun:test";

import { FileKindIcon } from "@agent-harness/app/features/kinds/FileKindIcon";
import { KIND_ICONS, KindIconName, PathKind, SkillIcon, CommandIcon, fileIconName } from "@agent-harness/app/features/kinds/KindIcons";
import { KIND_SHAPES } from "@agent-harness/app/features/kinds/KindShapes";
import { ReferenceChip } from "@agent-harness/app/features/chat/ReferenceChip";
import { SkillRows } from "@agent-harness/app/features/chat/SkillLoadedRow";

import { cleanup, render, releaseDom } from "./Dom";

releaseDom();
afterEach(cleanup);

describe("the icon of a path", () => {
  test.each<[string, PathKind, boolean, KindIconName]>([
    ["src", PathKind.Folder, false, KindIconName.Folder],
    ["src", PathKind.Folder, true, KindIconName.FolderOpen],
    ["README.md", PathKind.File, false, KindIconName.Text],
    ["a/b/index.ts", PathKind.File, false, KindIconName.Code],
    ["package.json", PathKind.File, false, KindIconName.Json],
    ["C:\\pics\\Photo.PNG", PathKind.File, false, KindIconName.Image],
    ["data.csv", PathKind.File, false, KindIconName.Spreadsheet],
    ["backup.tar.gz", PathKind.File, false, KindIconName.Archive],
    ["run.sh", PathKind.File, false, KindIconName.Shell],
    ["bun.lock", PathKind.File, false, KindIconName.Lock],
    [".env.local", PathKind.File, false, KindIconName.Lock],
    ["notes.xyz", PathKind.File, false, KindIconName.File],
    ["Makefile", PathKind.File, false, KindIconName.File],
    [".gitignore", PathKind.File, false, KindIconName.File],
    ["dir.d/", PathKind.Folder, false, KindIconName.Folder],
  ])("%s (%s, open %s) is %s", (path, kind, open, expected) => {
    expect(fileIconName(path, kind, open)).toBe(expected);
  });
});

test("a skill is a graduation cap and a command a square terminal", () => {
  expect(KIND_ICONS[KindIconName.Skill]).toBe(SkillIcon);
  expect(KIND_ICONS[KindIconName.Command]).toBe(CommandIcon);
  const { container } = render(<><SkillIcon /><CommandIcon /></>);
  expect(container.querySelector("svg.lucide-graduation-cap")).not.toBeNull();
  expect(container.querySelector("svg.lucide-square-terminal")).not.toBeNull();
});

test.each(Object.values(KindIconName))("the pill shapes of %s are the lucide shapes", (name) => {
  const Icon = KIND_ICONS[name];
  const { container } = render(<Icon />);
  const drawn = [...container.querySelectorAll("svg > *")].map((shape) => [shape.tagName, Object.fromEntries([...shape.attributes].map((attribute) => [attribute.name, attribute.value]))]);
  expect(drawn).toEqual(KIND_SHAPES[name].map(([tag, attributes]) => [tag, attributes]));
});

test("a file or folder row draws the icon of its path", () => {
  const { container } = render(<><FileKindIcon path="a.json" /><FileKindIcon path="src" kind={PathKind.Folder} open /></>);
  expect(container.querySelector("svg.lucide-file-json")).not.toBeNull();
  expect(container.querySelector("svg.lucide-folder-open")).not.toBeNull();
});

test.each([
  ["skill", "review", "M22 10v6"],
  ["file", "src/a.json", "M10 12a1 1 0 0 0-1 1v1a1 1 0 0 1-1 1 1 1 0 0 1 1 1v1a1 1 0 0 0 1 1"],
] as const)("a %s chip in a message draws its kind shape", (kind, id, d) => {
  const { container } = render(<ReferenceChip kind={kind} id={id} label={id} />);
  expect([...container.querySelectorAll("svg path")].map((shape) => shape.getAttribute("d"))).toContain(d);
});

test("a loaded skill row has the graduation cap", () => {
  const { container } = render(<SkillRows part={{ kind: "skill", status: "done", load: { skills: [{ name: "review", size: 0 }], tools: [], unresolved: [] }, checks: [] } as never} />);
  expect(container.querySelector('[data-slot="skill-loaded"] svg.lucide-graduation-cap')).not.toBeNull();
});
