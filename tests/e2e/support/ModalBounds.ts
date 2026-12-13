/** Run against a visible shared popup; geometry requires a real browser. */
export const inspectModalBounds = `async () => {
  const popup = document.querySelector('[data-slot="dialog-content"], [data-slot="alert-dialog-content"]');
  if (!popup) throw Error('No modal popup');
  for (const animation of popup.getAnimations({ subtree: true })) animation.finish();
  popup.scrollTop = 0;
  const rect = popup.getBoundingClientRect();
  const problems = [];
  if (rect.left < -1 || rect.top < -1 || rect.right > innerWidth + 1 || rect.bottom > innerHeight + 1) problems.push('popup outside viewport');
  const preview = popup.querySelector('textarea');
  if (preview && (preview.clientHeight <= 0 || preview.scrollHeight <= preview.clientHeight)) problems.push('preview has no scrollable content');
  if (preview) for (const slot of ['dialog-header', 'dialog-footer']) {
    const r = popup.querySelector('[data-slot="' + slot + '"]').getBoundingClientRect();
    if (r.top < rect.top - 1 || r.bottom > rect.bottom + 1) problems.push('preview ' + slot + ' initially clipped');
  }
  const overlay = document.querySelector('[data-slot="dialog-overlay"], [data-slot="alert-dialog-overlay"]');
  const backdrop = overlay?.getBoundingClientRect();
  if (!backdrop || backdrop.top > 0 || backdrop.left > 0 || backdrop.right < innerWidth || backdrop.bottom < innerHeight) problems.push('backdrop does not cover viewport');
  const actions = [...popup.querySelectorAll('button')];
  for (const action of actions) {
    action.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const r = action.getBoundingClientRect();
    const p = popup.getBoundingClientRect();
    if (r.top < p.top - 1 || r.bottom > p.bottom + 1 || r.left < p.left - 1 || r.right > p.right + 1) problems.push('unreachable action: ' + action.textContent);
  }
  popup.scrollTop = 0;
  return { viewport: [innerWidth, innerHeight], popup: { x: rect.x, y: rect.y, width: rect.width, height: rect.height }, scrollHeight: popup.scrollHeight, clientHeight: popup.clientHeight, previewHeight: preview?.clientHeight, background: getComputedStyle(popup).backgroundColor, problems };
}`;
