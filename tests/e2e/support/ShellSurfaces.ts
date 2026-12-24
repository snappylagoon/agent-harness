export const inspectShellSurfaces = `(() => {
  const problems = [];
  const visible = el => el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0 && getComputedStyle(el).visibility !== 'hidden';
  const surfaces = [...document.querySelectorAll('.main-surface')].filter(visible);
  if (!surfaces.length) problems.push('no visible main body');
  for (const surface of surfaces) {
    const s = getComputedStyle(surface), r = surface.getBoundingClientRect();
    const borders = [
      [s.borderTopWidth, s.borderTopColor],
      [s.borderRightWidth, s.borderRightColor],
      [s.borderBottomWidth, s.borderBottomColor],
      [s.borderLeftWidth, s.borderLeftColor],
    ];
    const radius = parseFloat(s.borderTopLeftRadius);
    const missingBorder = borders.some(([width, color]) => parseFloat(width) < 0.6 || parseFloat(width) > 1.1 || color === 'rgba(0, 0, 0, 0)' || color === 'transparent');
    if (missingBorder || radius <= 0) problems.push('body outline at ' + innerWidth);
    const frame = surface.closest('.dock-panel-frame');
    if (frame) {
      const f = frame.getBoundingClientRect();
      const content = [...document.querySelectorAll('.dv-groupview > .dv-content-container')].filter(visible).map(el => el.getBoundingClientRect()).find(c => Math.abs(c.left-f.left)<1 && Math.abs(c.top-f.top)<1);
      if (frame.closest('[data-dock-host]') && (!content || Math.abs(content.width-f.width)>1 || Math.abs(content.height-f.height)>1)) problems.push('pane allocation differs from library content box');
      if (Math.abs(r.left-f.left-4)>1 || Math.abs(f.bottom-r.bottom-8)>1) problems.push('pane body gutter');
    }
    for (const header of [...surface.querySelectorAll('.chat-header, [data-chat-embedded-header]')].filter(visible)) {
      const h=header.getBoundingClientRect();
      if (h.top<r.top-1 || h.bottom>r.bottom+1) problems.push('toolbar outside body');
    }
  }
  // Dockview can render a chat in its overlay root, outside the body surface's DOM subtree.
  for (const header of [...document.querySelectorAll('.chat-header, [data-chat-embedded-header]')].filter(visible)) {
    const style=getComputedStyle(header);
    const inset=(parseFloat(style.getPropertyValue('--chrome-height'))-parseFloat(style.getPropertyValue('--chrome-control-height')))/2;
    if (Math.abs(parseFloat(style.paddingInlineStart)-inset)>0.1 || Math.abs(parseFloat(style.paddingInlineEnd)-inset)>0.1) problems.push('unequal chat header inset at ' + innerWidth);
  }
  // The first row of the right sidebar ends on the same line as the chat header beside it.
  const row = document.querySelector('[data-slot=right-sidebar-body] .border-b');
  if (row && visible(row)) {
    const line = row.getBoundingClientRect();
    for (const header of [...document.querySelectorAll('.chat-header')].filter(visible)) {
      const h = header.getBoundingClientRect();
      if (Math.abs(h.top - line.top) < 4 && Math.abs(h.bottom - line.bottom) > 0.1) problems.push('right sidebar line off the chat header by ' + (h.bottom - line.bottom).toFixed(3) + 'px');
    }
  }
  {
    for (const footer of document.querySelectorAll('.desktop-shell [data-slot=sidebar-footer]')) {
      if (parseFloat(getComputedStyle(footer).borderTopWidth)) problems.push('left footer separator');
    }
    for (const seam of document.querySelectorAll('[data-slot=sidebar-container], [data-surface=sidebar-right]')) {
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
