export const renderProbe: { on: ((name: string) => void) | null } = { on: null };

export const probeRender = (name: string): void => renderProbe.on?.(name);
