import { afterEach, describe, expect, mock, test } from "bun:test";
import { createElement } from "react";

import { PickerBody } from "@agent-harness/app/features/chat/ComposerContextMenuPicker";
import { SearchViewKind } from "@agent-harness/app/features/chat/MentionSearchState";
import type { SearchView } from "@agent-harness/app/features/chat/MentionSearchState";
import { RowKind, fileRow } from "@agent-harness/app/features/chat/PickerEntries";
import type { PickerRow } from "@agent-harness/app/features/chat/PickerEntries";
import { PickerSource, PickerTrigger } from "@agent-harness/app/features/chat/PickerState";
import { LoadState } from "@agent-harness/app/client/LoadState";
import { cleanup, fireEvent, releaseDom, render, within } from "./Dom";

releaseDom();

// The `@` popover drawn directly with fixed props: one visible thing per search state, one heading for each kind that shows, also when it is the only one, the file row's name then folder.

const hit = (name: string, dir: string, kind: "file" | "folder" = "file") => ({ name, path: `/p/${dir}/${name}`, dir, kind, root: "/p" });
const file = fileRow(hit("App.tsx", "src"));
const folder = fileRow(hit("src", "", "folder"));
const row = (kind: RowKind, name: string): PickerRow => ({ ...file, id: `${kind}:${name}`, kind, name, description: "", path: "", badge: "", origin: "" });

// The popover shell (base-ui) is not under test; `PickerBody` is the frame inside it.
function draw(rows: readonly PickerRow[], search: SearchView | null, onRetry: () => void = () => undefined) {
  render(
    createElement(PickerBody, {
      trigger: PickerTrigger.Mention,
      source: PickerSource.Typed,
      query: "",
      rows,
      lists: LoadState.Ready,
      search,
      onRetry,
      selected: rows[0]?.id ?? "",
      listRef: null,
      onQuery: () => undefined,
      onChoose: () => undefined,
      onSearchKeyDown: () => undefined,
      onSearchBlur: () => undefined,
    }),
  );
  return within(document.body);
}

afterEach(cleanup);

describe("the @ popover states", () => {
  test.each([
    ["idle", [], { kind: SearchViewKind.Idle }, /Type to search files and folders/],
    ["loading without items", [], { kind: SearchViewKind.Loading, items: [] }, /Searching/],
    ["loading with items", [file], { kind: SearchViewKind.Loading, items: [hit("App.tsx", "src")] }, /Searching/],
    ["empty", [], { kind: SearchViewKind.Empty }, /No file or folder matches\./],
    ["error", [], { kind: SearchViewKind.Error, message: "The search failed.", canRetry: true }, /The search failed\./],
  ] as const)("%s shows its one message", (_name, rows, search, text) => {
    const screen = draw(rows, search as SearchView);
    expect(screen.getByText(text)).toBeTruthy();
  });

  test("a loading row keeps the previous rows", () => {
    const screen = draw([file], { kind: SearchViewKind.Loading, items: [hit("App.tsx", "src")] });
    expect(screen.getByText("App.tsx")).toBeTruthy();
  });

  test("a list shows its rows and no status row", () => {
    const screen = draw([file], { kind: SearchViewKind.List, items: [hit("App.tsx", "src")] });
    expect(screen.getByText("App.tsx")).toBeTruthy();
    expect(screen.queryByText("Searching")).toBeNull();
  });

  test("the error row has a Retry that asks once", () => {
    const onRetry = mock(() => undefined);
    const screen = draw([], { kind: SearchViewKind.Error, message: "The search failed.", canRetry: true }, onRetry);
    expect(screen.getByRole("alert")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe("the group headings", () => {
  test.each([
    ["commands and skills", [row(RowKind.Command, "a"), row(RowKind.Skill, "b")], ["Commands", "Skills"]],
    ["files and folders", [file, folder], ["Files", "Folders"]],
    ["one kind", [file, fileRow(hit("b.ts", "src"))], ["Files"]],
  ] as const)("%s", (_name, rows, headings) => {
    const screen = draw(rows, { kind: SearchViewKind.List, items: [] });
    for (const label of ["Commands", "Skills", "Files", "Folders"]) {
      expect(screen.queryAllByText(label).length > 0).toBe((headings as readonly string[]).includes(label));
    }
  });
});

describe("a file row", () => {
  test("shows the name, then the folder", () => {
    const screen = draw([file], { kind: SearchViewKind.List, items: [] });
    const name = screen.getByText("App.tsx");
    const dir = screen.getByText("src");
    expect(name.compareDocumentPosition(dir) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
