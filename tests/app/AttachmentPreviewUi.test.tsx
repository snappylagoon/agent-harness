import { afterEach, expect, spyOn, test } from "bun:test";
import { AttachmentThumbnail, useAttachmentUrls } from "@agent-harness/app/features/chat/AttachmentPreview";
import { useState } from "react";

import { cleanup, fireEvent, render, releaseDom } from "./Dom";

releaseDom();
afterEach(cleanup);

function Row({ files }: { readonly files: readonly File[] }) {
  const [chips, setChips] = useState(files.map((file) => ({ id: file.name, file })));
  const urls = useAttachmentUrls(chips);
  return <>{chips.map((chip, position) => urls.has(chip.id) ? <AttachmentThumbnail key={chip.id} name={chip.file.name} url={urls.get(chip.id)!} index={position + 1} onRemove={() => setChips((now) => now.filter((other) => other.id !== chip.id))} /> : null)}</>;
}

test("the round remove button drops the thumbnail and revokes its URL; the rest is revoked on unmount", () => {
  let n = 0;
  const create = spyOn(URL, "createObjectURL").mockImplementation(() => `blob:t${++n}`);
  const revoke = spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  const files = [new File(["1"], "one.png", { type: "image/png" }), new File(["2"], "two.png", { type: "image/png" })];
  const ui = render(<Row files={files} />);
  expect(create).toHaveBeenCalledTimes(2);
  expect(ui.getByText("#2")).toBeTruthy();
  fireEvent.click(ui.getByRole("button", { name: "Remove attachment one.png" }));
  expect(ui.queryByRole("button", { name: "Remove attachment one.png" })).toBeNull();
  expect(revoke.mock.calls.map((call) => call[0])).toEqual(["blob:t1"]);
  ui.unmount();
  expect(revoke.mock.calls.map((call) => call[0])).toEqual(["blob:t1", "blob:t2"]);
  create.mockRestore();
  revoke.mockRestore();
});
