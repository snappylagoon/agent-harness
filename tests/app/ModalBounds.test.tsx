import { afterEach, expect, test } from "bun:test";
import { act, useState } from "react";
const { cleanup, render, fireEvent, within, waitFor, releaseDom } = await import("./Dom");
const { PastedTextPreview } = await import("@/features/chat/PastedTextPreview");
const { Dialog, DialogContent, DialogTitle } = await import("@/components/ui/dialog");
const { AlertDialog, AlertDialogContent, AlertDialogTitle } = await import("@/components/ui/alert-dialog");
const { registerBrowserSurface } = await import("@/features/browser/Surface");
releaseDom();
afterEach(cleanup);

test.each(["Close", "Move into message"])("preview action %s closes through its owner", async (action) => {
  const text = "long pasted text\n".repeat(2000);
  let moved = false;
  function Fixture() {
    const [open, setOpen] = useState(true);
    return open ? <PastedTextPreview name="pasted-text.txt" text={text} onClose={() => setOpen(false)} onMove={() => { moved = true; setOpen(false); }} /> : <p>Closed</p>;
  }
  render(<Fixture />);
  const body = within(document.body);
  const preview = body.getByLabelText("Pasted text preview") as HTMLTextAreaElement;
  expect(preview.readOnly).toBe(true);
  expect(preview.value).toBe(text);
  fireEvent.click(body.getByRole("button", { name: action }));
  await waitFor(() => body.getByText("Closed"));
  expect(moved).toBe(action === "Move into message");
});

test.each(["dialog", "alertdialog"])("%s waits for native hide acknowledgement and releases on unmount", async (role) => {
  let acknowledge: (() => void) | undefined;
  const visibility: boolean[] = [];
  const surface = registerBrowserSurface({ subscribe: () => () => undefined, command: async (command) => {
    if (command.kind === "geometry") {
      visibility.push(command.geometry.visible);
      if (!command.geometry.visible) await new Promise<void>((resolve) => { acknowledge = resolve; });
    }
  } }, { scopeKey: "modal-test", paneId: role, instanceId: role });
  surface.measure({ x: 0, y: 0, width: 400, height: 300, scale: 1, visible: true });
  try {
    const view = render(role === "dialog" ? <Dialog open><DialogContent><DialogTitle>Native overlay</DialogTitle></DialogContent></Dialog> : <AlertDialog open><AlertDialogContent><AlertDialogTitle>Native overlay</AlertDialogTitle></AlertDialogContent></AlertDialog>);
    expect(within(document.body).queryByRole(role)).toBeNull();
    expect(visibility.at(-1)).toBe(false);
    await act(async () => { acknowledge!(); });
    await waitFor(() => within(document.body).getByRole(role));
    view.unmount();
    expect(visibility.at(-1)).toBe(true);
  } finally { surface.close(); }
});
