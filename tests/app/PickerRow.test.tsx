import { afterEach, expect, test } from "bun:test";

import type { PickerRow } from "@agent-harness/app/features/chat/PickerEntries";
import { RowView } from "@agent-harness/app/features/chat/PickerRow";

import { cleanup, render, releaseDom } from "./Dom";

releaseDom();
afterEach(cleanup);

const row = (kind: PickerRow["kind"], name: string): PickerRow => ({ id: `${kind}:${name}`, kind, name, namespace: null, description: "", hint: "", badge: "", origin: "", confirm: false, path: "", requiredArguments: 0, selectable: true, reason: null });

test.each([
  ["command", "review", "lucide-square-terminal"],
  ["skill", "review", "lucide-graduation-cap"],
  ["file", "app.ts", "lucide-file-code"],
  ["file", "notes.md", "lucide-file-text"],
  ["folder", "src", "lucide-folder"],
] as const)("a %s row %s shows %s", (kind, name, icon) => {
  const { container } = render(<RowView row={row(kind, name)} />);
  const svg = container.querySelector("svg")!;
  expect(svg.classList.contains(icon)).toBe(true);
  expect(svg.getAttribute("aria-hidden")).toBe("true");
});
