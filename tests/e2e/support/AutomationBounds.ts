/** Run in a real browser with a saved automation script selected; also run while delete confirmation is open. */
export const inspectAutomationBounds = `async () => {
  const popup = document.querySelector('.automation-dialog');
  if (!popup) return { problems: ['missing popup'], viewport: [innerWidth, innerHeight] };
  for (const animation of popup.getAnimations({ subtree: true })) animation.finish();
  const rect = element => { const r = element.getBoundingClientRect(); return { x:r.x, y:r.y, width:r.width, height:r.height, right:r.right, bottom:r.bottom }; };
  const bounds = rect(popup), problems = [], actions = [];
  if (bounds.x < -1 || bounds.y < -1 || bounds.right > innerWidth + 1 || bounds.bottom > innerHeight + 1) problems.push('popup outside viewport');
  for (const element of popup.querySelectorAll('button,input,select,textarea,a[download]')) {
    element.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    await new Promise(resolve => requestAnimationFrame(resolve));
    const r = rect(element), name = element.getAttribute('aria-label') || element.textContent || element.id;
    const clip = { x:Math.max(0,bounds.x), y:Math.max(0,bounds.y), right:Math.min(innerWidth,bounds.right), bottom:Math.min(innerHeight,bounds.bottom) };
    for (let parent = element.parentElement; parent && parent !== popup; parent = parent.parentElement) {
      const style = getComputedStyle(parent), b = rect(parent);
      if (/auto|scroll|hidden|clip/.test(style.overflowX)) { clip.x = Math.max(clip.x,b.x); clip.right = Math.min(clip.right,b.right); }
      if (/auto|scroll|hidden|clip/.test(style.overflowY)) { clip.y = Math.max(clip.y,b.y); clip.bottom = Math.min(clip.bottom,b.bottom); }
    }
    const full = element.tagName === 'TEXTAREA' ? r.width > 0 && Math.min(r.bottom,clip.bottom) > Math.max(r.y,clip.y) : r.x >= clip.x-1 && r.y >= clip.y-1 && r.right <= clip.right+1 && r.bottom <= clip.bottom+1;
    const x = (Math.max(r.x,clip.x) + Math.min(r.right,clip.right))/2, y = (Math.max(r.y,clip.y) + Math.min(r.bottom,clip.bottom))/2;
    const hit = document.elementFromPoint(x,y);
    const reachable = full && (element.disabled || hit === element || element.contains(hit));
    if (!reachable) problems.push('unreachable ' + name);
    actions.push({ name, disabled:element.disabled || false, rect:r, clip, reachable });
  }
  popup.scrollTop = 0;
  const overlay = document.querySelector('[data-slot="dialog-overlay"]');
  const backdrop = overlay && rect(overlay);
  if (!backdrop || backdrop.x > 0 || backdrop.y > 0 || backdrop.right < innerWidth || backdrop.bottom < innerHeight) problems.push('backdrop does not cover viewport');
  return { viewport:[innerWidth,innerHeight], popup:bounds, overflow:getComputedStyle(popup).overflow, scrollHeight:popup.scrollHeight, clientHeight:popup.clientHeight, source:popup.querySelector('textarea')?.value, background:getComputedStyle(popup).backgroundColor, actions, problems };
}`;
