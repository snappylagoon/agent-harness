import { afterEach, expect, test } from "bun:test";

import { ReferenceChip } from "@agent-harness/app/features/chat/ReferenceChip";

import { cleanup, render, releaseDom } from "./Dom";

releaseDom();
afterEach(cleanup);

test("a chip shows its label, kind and full id", () => {
  const { container } = render(<ReferenceChip kind="file" id="src/a.ts" label="a.ts" />);
  const chip = container.querySelector<HTMLElement>('[data-slot="reference-chip"]')!;
  expect(chip.dataset["kind"]).toBe("file");
  expect(chip.textContent).toBe("a.ts");
  expect(chip.title).toBe("src/a.ts");
  expect(chip.getAttribute("aria-label")).toBe("File: a.ts");
});

test("an issue chip shows its label and key", () => {
  const { container } = render(<ReferenceChip kind="issue" id="owner/repo#41" label="Login bug" />);
  const chip = container.querySelector<HTMLElement>('[data-slot="reference-chip"]')!;
  expect(chip.dataset["kind"]).toBe("issue");
  expect(chip.textContent).toBe("Login bug");
  expect(chip.title).toBe("owner/repo#41");
  expect(chip.getAttribute("aria-label")).toBe("Issue: Login bug");
});
