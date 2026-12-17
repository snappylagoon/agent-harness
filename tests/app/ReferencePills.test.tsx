import { afterEach, expect, test } from "bun:test";
import { act, useRef } from "react";

import type { ComposerBoxHandle } from "@agent-harness/app/features/editor/Controller";
import { EditorCore } from "@agent-harness/app/features/editor/EditorCore";
import { attachmentCount, referenceCatalogue } from "@agent-harness/app/features/editor/Pills";
import { composerProfile } from "@agent-harness/app/features/editor/Profiles";
import type { ReferenceCatalogue } from "@agent-harness/app/features/editor/ReferenceTokens";

import { cleanup, render, releaseDom } from "./Dom";

releaseDom();
afterEach(cleanup);

const ready = (skills: string[], paths: string[] = [], folders: string[] = []): ReferenceCatalogue => ({ status: "ready", skills: new Set(skills), paths: new Set(paths), folders: new Set(folders) });
const profile = composerProfile();
let handle: { current: ComposerBoxHandle | null } = { current: null };
const editor = () => handle.current!.editor!;

function Host({ text, catalogue, count = 0 }: { readonly text: string; readonly catalogue: ReferenceCatalogue; readonly count?: number }) {
  handle = useRef<ComposerBoxHandle | null>(null);
  return <EditorCore value={text} onChange={() => {}} profile={profile} extras={[attachmentCount.of(count), referenceCatalogue.of(catalogue)]} handleRef={handle} />;
}

const pillsOf = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>(".cm-reference-pill")].map((pill) => `${pill.dataset["kind"]}/${pill.dataset["state"]}`);

test.each([
  ["a known skill is a pill", "$review ", ready(["review"]), ["skill/pill"]],
  ["an unknown skill stays text", "$nope ", ready(["review"]), []],
  ["a loading catalogue draws nothing", "$review ", { status: "loading" } as ReferenceCatalogue, []],
  ["a known file and a known folder", "@a/b.ts @a/", ready([], ["a/b.ts", "a/"], ["a/"]), ["file/pill", "folder/pill"]],
] as const)("%s", (_name, text, catalogue, expected) => {
  const { container } = render(<Host text={text} catalogue={catalogue} />);
  expect(pillsOf(container)).toEqual(expected);
});

test("a ready catalogue without the skill makes the drawn pill unavailable; a failed one keeps it", () => {
  const { container, rerender } = render(<Host text="$review " catalogue={ready(["review"])} />);
  rerender(<Host text="$review " catalogue={{ status: "failed" }} />);
  expect(pillsOf(container)).toEqual(["skill/pill"]);
  rerender(<Host text="$review " catalogue={ready([])} />);
  expect(pillsOf(container)).toEqual(["skill/unavailable"]);
  expect(container.querySelector(".cm-reference-pill")!.getAttribute("aria-label")).toBe("Skill: review (unavailable)");
});

test("pills() gives the drawn tokens and removePill removes one whole, with one space", () => {
  render(<Host text={"hi 😀 $review go"} catalogue={ready(["review"])} />);
  expect(editor().pills()).toEqual([{ kind: "skill", id: "review", label: "review", state: "pill", from: 6, to: 13 }]);
  expect(editor().pills("file")).toEqual([]);
  act(() => editor().removePill({ from: 7, to: 13 }));
  expect(editor().getValue()).toBe("hi 😀 $review go");
  act(() => editor().removePill({ from: 6, to: 13 }));
  expect(editor().getValue()).toBe("hi 😀 go");
});

test("the image pill is untouched", () => {
  const { container } = render(<Host text="[Image #1] " catalogue={ready([])} count={1} />);
  expect(container.querySelector('[data-slot="attachment-pill"]')!.getAttribute("aria-label")).toBe("Image #1");
});

test.each([
  ["$review ", ready(["review"]), "M22 10v6"],
  ["@a/b.json ", ready([], ["a/b.json"]), "M10 12a1 1 0 0 0-1 1v1a1 1 0 0 1-1 1 1 1 0 0 1 1 1v1a1 1 0 0 0 1 1"],
] as const)("the pill of %j draws its kind icon", (text, catalogue, d) => {
  const { container } = render(<Host text={text} catalogue={catalogue} />);
  expect([...container.querySelectorAll(".cm-reference-pill svg path")].map((shape) => shape.getAttribute("d"))).toContain(d);
});
