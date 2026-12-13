/** Geometry of the real shell/body owners, including Dockview's overlay panes.
 * Runs in a browser: DOM emulators cannot prove allocation or breakpoints. */
export const inspectShellSurfaces = `(() => {
  const problems = [];
  const desktop = matchMedia('(min-width: 1024px)').matches;
  const visible = el => el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0 && getComputedStyle(el).visibility !== 'hidden';
  const surfaces = [...document.querySelectorAll('.main-surface')].filter(visible);
  if (!surfaces.length) problems.push('no visible main body');
  for (const surface of surfaces) {
    const s = getComputedStyle(surface), r = surface.getBoundingClientRect();
    const border = parseFloat(s.borderTopWidth), radius = parseFloat(s.borderTopLeftRadius);
    if (desktop ? border < 0.6 || border > 1.1 || radius <= 0 : border !== 0 || radius !== 0) problems.push('body outline at ' + innerWidth);
    const frame = surface.closest('.dock-panel-frame');
    if (frame) {
      const f = frame.getBoundingClientRect();
      const content = [...document.querySelectorAll('.dv-groupview > .dv-content-container')].filter(visible).map(el => el.getBoundingClientRect()).find(c => Math.abs(c.left-f.left)<1 && Math.abs(c.top-f.top)<1);
      if (!content || Math.abs(content.width-f.width)>1 || Math.abs(content.height-f.height)>1) problems.push('pane allocation differs from library content box');
      if (Math.abs(r.left-f.left-(desktop?4:0))>1 || Math.abs(f.bottom-r.bottom-(desktop?8:0))>1) problems.push('pane body gutter');
    }
    for (const header of surface.querySelectorAll('.chat-header')) {
      const h=header.getBoundingClientRect();
      if (h.top<r.top-1 || h.bottom>r.bottom+1) problems.push('toolbar outside body');
    }
  }
  if (desktop) {
    for (const footer of document.querySelectorAll('.desktop-shell [data-slot=sidebar-footer]')) {
      if (parseFloat(getComputedStyle(footer).borderTopWidth)) problems.push('left footer separator');
    }
    for (const seam of document.querySelectorAll('[data-slot=sidebar-container], [data-surface=sidebar-right], [data-surface=sidebar-right-closed]')) {
      const s=getComputedStyle(seam);
      if (parseFloat(s.borderLeftWidth) || parseFloat(s.borderRightWidth)) problems.push('persistent shell seam');
    }
    const shell=document.querySelector('.desktop-shell');
    const main=document.querySelector('[data-slot=sidebar-inset]');
    if(shell && main && getComputedStyle(shell).backgroundColor!==getComputedStyle(main).backgroundColor) problems.push('central outer frame background');
  }
  if (document.documentElement.scrollWidth>innerWidth) problems.push('page overflow');
  return problems;
})()`;
