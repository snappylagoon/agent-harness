import "./DomRegister";
import { expect, spyOn, test } from "bun:test";
import { createRequire } from "node:module";
import { downloadVisual } from "@agent-harness/app/features/markdown/VisualExport";

const appRequire = createRequire(new URL("../../apps/agent-harness-app/package.json", import.meta.url));
const capture = await import(appRequire.resolve("html-to-image"));

test("downloading a visual hands off its PNG and releases the temporary URL", async () => {
  const blob = new Blob(["png"], { type: "image/png" });
  const render = spyOn(capture, "toBlob").mockResolvedValue(blob);
  const create = spyOn(URL, "createObjectURL").mockReturnValue("blob:visual-test");
  const revoke = spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  let download: { name: string; url: string } | undefined;
  const click = spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { download = { name: this.download, url: this.href }; });
  try {
    await downloadVisual(document.createElement("div"), "Vega-Lite");
    expect(create).toHaveBeenCalledWith(blob);
    expect(download).toEqual({ name: "vega-lite.png", url: "blob:visual-test" });
    await new Promise(resolve => setTimeout(resolve, 1100));
    expect(revoke).toHaveBeenCalledWith("blob:visual-test");
    expect(document.querySelector('a[download="vega-lite.png"]')).toBeNull();
  } finally { render.mockRestore(); create.mockRestore(); revoke.mockRestore(); click.mockRestore(); }
});

test("failed PNG capture cannot create a download or orphan a URL", async () => {
  const render = spyOn(capture, "toBlob").mockRejectedValue(new Error("Capture failed"));
  const create = spyOn(URL, "createObjectURL");
  try {
    await expect(downloadVisual(document.createElement("div"), "Mermaid")).rejects.toThrow("Capture failed");
    expect(create).not.toHaveBeenCalled();
  } finally { render.mockRestore(); create.mockRestore(); }
});
