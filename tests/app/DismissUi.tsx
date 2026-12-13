import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { dismissToasts, notifyError, notifyInfo } from "@agent-harness/app/lib/Toast";
import { setNative } from "@agent-harness/app/native/Native";

import { cleanup, fireEvent, render, waitFor, waitUntilGone, within } from "./Dom";

// Every alert can be dismissed: a toast by its close button or by a press on it, an inline notice the same, and it stays gone until its
// message changes. What states a condition that is still true (the whole-screen failure) has no close button. Registered by Ui.test.tsx.

const demoConnection = (): Connection => {
  const demo = createDemoBackend({ validate: true });
  return { mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
};

const open = (hash: string, connection = demoConnection()) => {
  window.location.hash = hash;
  return { view: render(<App connection={connection} />), connection };
};

const css = readFileSync(join(dirname(Bun.resolveSync("@agent-harness/app/App", import.meta.dir)), "index.css"), "utf8");

const picker = (path: string) => setNative({ notify: async () => {}, openExternal: async () => {}, openPath: async () => false, pickFiles: async () => [path] });

/** Opens the attachments screen with a picker that returns a path (a build that cannot read it reports a notice). */
async function withNotice(path: string) {
  const connection = demoConnection();
  await connection.client.sessions.create({ title: "Docs" });
  const restore = picker(path);
  const ui = open("#/attachments", connection);
  await waitFor(() => ui.view.getByText("No files in this session yet."));
  fireEvent.click(ui.view.getByText("Choose files"));
  await waitFor(() => ui.view.getByRole("alert"));
  return { ...ui, restore };
}

export function dismissTests(): void {
  describe("dismissible alerts", () => {
    beforeEach(() => {
      dismissToasts(); // other tests leave toasts in the global store
      window.location.hash = "";
    });
    afterEach(() => {
      dismissToasts();
      cleanup();
    });

    describe("close button position", () => {
      test("a toast's close button is anchored inside its top-right corner", () => {
        const rule = css.match(/\.toaster \[data-sonner-toast\] \.cn-toast-close \{([^}]*)\}/)?.[1] ?? "";
        expect(rule).toMatch(/left:\s*auto/);
        expect(rule).toMatch(/right:\s*0\.5rem/);
        expect(rule).toMatch(/top:\s*0\.5rem/);
        expect(rule).toMatch(/transform:\s*none/);
      });

      test("an inline alert's close button is anchored at its top-right corner", async () => {
        const ui = await withNotice("/docs/a.pdf");
        try {
          const button = ui.view.getByRole("button", { name: "Dismiss alert" });
          expect(button.className).toContain("absolute");
          expect(button.className).toMatch(/\btop-\d/);
          expect(button.className).toMatch(/\bright-\d/);
          expect(button.className).not.toMatch(/\bleft-/);
        } finally {
          ui.restore();
        }
      });
    });

    describe("toasts", () => {
      test("an error toast has a close button that dismisses it", async () => {
        const ui = open("#/sessions");
        notifyError(new Error("Disk is full"));
        await waitFor(() => ui.view.getByText("Disk is full"));
        fireEvent.click(within(ui.view.getByText("Disk is full").closest("[data-sonner-toast]") as HTMLElement).getByRole("button", { name: "Dismiss" }));
        await waitUntilGone(() => ui.view.queryByText("Disk is full"));
      });

      test("pressing the body of a toast dismisses it", async () => {
        const ui = open("#/sessions");
        notifyInfo("Saved the note");
        fireEvent.click(await waitFor(() => ui.view.getByText("Saved the note")));
        await waitUntilGone(() => ui.view.queryByText("Saved the note"));
      });

      test("pressing a button inside a toast does not dismiss it", async () => {
        const ui = open("#/sessions");
        let pressed = 0;
        notifyInfo("Filed away", <button onClick={() => (pressed += 1)}>Open it</button>);
        fireEvent.click(await waitFor(() => ui.view.getByRole("button", { name: "Open it" })));
        await new Promise((resolve) => setTimeout(resolve, 500));
        expect(pressed).toBe(1);
        expect(ui.view.getByText("Filed away")).toBeTruthy();
      });
    });

    describe("inline alerts", () => {
      test("the close button dismisses a failed-action notice", async () => {
        const ui = await withNotice("/docs/a.pdf");
        try {
          fireEvent.click(ui.view.getByRole("button", { name: "Dismiss alert" }));
          await waitUntilGone(() => ui.view.queryByRole("alert"));
        } finally {
          ui.restore();
        }
      });

      test("pressing the notice itself dismisses it", async () => {
        const ui = await withNotice("/docs/a.pdf");
        try {
          fireEvent.click(ui.view.getByText(/\/docs\/a\.pdf/));
          await waitUntilGone(() => ui.view.queryByRole("alert"));
        } finally {
          ui.restore();
        }
      });

      test("a new failure with another message shows the notice again", async () => {
        const ui = await withNotice("/docs/a.pdf");
        try {
          fireEvent.click(ui.view.getByRole("button", { name: "Dismiss alert" }));
          await waitUntilGone(() => ui.view.queryByRole("alert"));
          ui.restore();
          const again = picker("/docs/b.pdf");
          try {
            fireEvent.click(ui.view.getByText("Choose files"));
            await waitFor(() => expect(ui.view.getByRole("alert").textContent).toContain("b.pdf"));
          } finally {
            again();
          }
        } finally {
          ui.restore();
        }
      });

      test("a whole-screen failure has no close button", async () => {
        const ui = open("#/files/nope");
        await waitFor(() => ui.view.getByRole("alert"), { timeout: 3000 });
        expect(ui.view.queryByRole("button", { name: "Dismiss alert" })).toBeNull();
      });
    });
  });
}
