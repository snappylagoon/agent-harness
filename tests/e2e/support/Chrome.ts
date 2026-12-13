/** Runs in the browser against actual chat and dock owners, including portal-free header actions. */
export type ChromeMeasurement = { readonly owner: string; readonly height: number; readonly controlHeights: readonly number[]; readonly problems: readonly string[] };

export const inspectChatChrome = `(() => {
  const visible = (el) => el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0 && getComputedStyle(el).visibility !== "hidden";
  const height = (el) => el.getBoundingClientRect().height;
  const token = (el, name) => parseFloat(getComputedStyle(el).getPropertyValue(name));
  const rows = [...document.querySelectorAll(".chat-header, .dv-tabs-and-actions-container, [data-chat-workspace-tabs], [data-chat-embedded-header], [data-main-mobile-header]")].filter(visible);
  return rows.map((row) => {
    const r = row.getBoundingClientRect();
    const controls = [...row.querySelectorAll("button, a, [data-slot=tab-close], .dv-tab, .dv-default-tab-action")].filter(visible);
    const problems = [];
    if (Math.abs(height(row) - token(row, "--chrome-height")) > 1) problems.push("row height");
    for (const control of controls) {
      const c = control.getBoundingClientRect();
      if (Math.abs(c.height - token(control, "--chrome-control-height")) > 1) problems.push((control.getAttribute("aria-label") ?? control.className) + ": control height");
      if (Math.abs((c.top + c.bottom) / 2 - (r.top + r.bottom) / 2) > 1) problems.push((control.getAttribute("aria-label") ?? control.className) + ": vertical center");
    }
    return { owner: row.className, height: r.height, controlHeights: controls.map(height), problems };
  });
})()`;
