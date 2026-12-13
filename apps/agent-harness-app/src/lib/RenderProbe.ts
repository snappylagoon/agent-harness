// A seam for tests that count renders (tests/app/DockRenders.test.tsx): a component calls `probeRender("pane:<id>")` in its body, and the test sets `renderProbe.on`.
// With no probe set it costs one property read.
export const renderProbe: { on: ((name: string) => void) | null } = { on: null };

export const probeRender = (name: string): void => renderProbe.on?.(name);
