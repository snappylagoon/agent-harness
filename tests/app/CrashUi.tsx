import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { ErrorBoundary } from "@agent-harness/app/lib/ErrorBoundary";

import { cleanup, render, waitFor, within } from "./Dom";

// What a person sees when the app cannot draw: never a blank window. The error boundary (a render error) and the crash guard (a page that
// failed before React drew anything). One DOM per process: registered by Ui.test.tsx, which owns that file.

const GUARD = readFileSync(join(import.meta.dir, "../../apps/agent-harness-app/public/crash-guard.js"), "utf8");

function Broken(): never {
  throw new Error("Invalid hook call");
}

export function crashTests(): void {
  describe("crash screens", () => {
    afterEach(() => {
      cleanup();
      document.body.innerHTML = "";
    });

    test("a render error shows its message and a Reload button, not a blank page", () => {
      const original = console.error;
      console.error = () => undefined;
      try {
        const view = render(
          <ErrorBoundary>
            <Broken />
          </ErrorBoundary>,
        );
        expect(view.getByRole("alert").textContent).toContain("Invalid hook call");
        expect(view.getByRole("button", { name: "Reload" })).toBeTruthy();
      } finally {
        console.error = original;
      }
    });

    test("children render untouched when nothing fails", () => {
      const view = render(
        <ErrorBoundary>
          <p>fine</p>
        </ErrorBoundary>,
      );
      expect(view.getByText("fine")).toBeTruthy();
    });

    test.each([
      ["an error before React drew anything is written into the page", true, "boom at start"],
      ["an empty page with no error still explains itself", false, "Nothing was drawn"],
    ] as const)("crash guard: %s", async (_name, withError, text) => {
      document.body.innerHTML = '<div id="root"></div>';
      (window as unknown as { __crashGuardDelayMs: number }).__crashGuardDelayMs = 5;
      new Function(GUARD)();
      if (withError) {
        window.dispatchEvent(new ErrorEvent("error", { message: "boom at start", error: new Error("boom at start") }));
      }
      window.dispatchEvent(new Event("load"));
      const alert = await waitFor(() => within(document.body).getByRole("alert"));
      expect(alert.textContent).toContain(text);
      expect(within(alert).getByRole("button", { name: "Reload" })).toBeTruthy();
    });

    test("crash guard: a page that drew something is left alone", async () => {
      document.body.innerHTML = '<div id="root"><p>app</p></div>';
      (window as unknown as { __crashGuardDelayMs: number }).__crashGuardDelayMs = 5;
      new Function(GUARD)();
      window.dispatchEvent(new Event("load"));
      await new Promise((resolve) => setTimeout(resolve, 40));
      expect(document.querySelector("[data-crash-guard]")).toBeNull();
    });
  });
}
