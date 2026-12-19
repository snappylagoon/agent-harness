/** Capture the actual visual, excluding controls and the modal's pan/zoom transform. */
export async function visualPng(content: HTMLElement): Promise<Blob> {
  const { toBlob } = await import("html-to-image");
  const target = content.querySelector<SVGElement>("svg[aria-roledescription], svg.marks") ?? content;
  const blob = await toBlob(target as HTMLElement, {
    pixelRatio: 2,
    backgroundColor: getComputedStyle(content).backgroundColor,
    style: { transform: "none", maxHeight: "none", overflow: "visible" },
    filter: node => !(node instanceof Element && node.hasAttribute("data-visual-controls")),
  });
  if (blob === null) throw new Error("The visual could not be copied as an image.");
  return blob;
}

/** Use the same PNG capture as copying; release the download URL after handoff. */
export async function downloadVisual(content: HTMLElement, type: string): Promise<void> {
  const blob = await visualPng(content);
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${type.toLowerCase().replace(/[^a-z0-9-]+/g, "-")}.png`;
  document.body.append(link);
  try { link.click(); } finally { link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
}
