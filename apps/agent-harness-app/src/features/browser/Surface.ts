import type { BrowserAdapter, BrowserGeometry, BrowserIdentity } from "./Contract";
type Surface = { adapter: BrowserAdapter; identity: BrowserIdentity; geometry: BrowserGeometry; fail: (error: unknown) => void };
/** One shell-owned allocation registry. A lease also covers surfaces created while an overlay is open. */
const surfaces = new Map<string, Surface>();
const leases = new Set<symbol>();
export const hasBrowserSurfaces = (): boolean => surfaces.size > 0;
export type BrowserOcclusion = (() => void) & { ready: Promise<void>; pending: boolean };
function apply(surface: Surface): Promise<void> {
  surface.geometry = { ...surface.geometry, revision: surface.geometry.revision + 1 };
  return surface.adapter.command({ ...surface.identity, kind: "geometry", geometry: { ...surface.geometry, visible: surface.geometry.visible && leases.size === 0 } }).catch(async error => {
    if (surfaces.get(surface.identity.instanceId) === surface) {
      surfaces.delete(surface.identity.instanceId); surface.fail(error);
      // An overlay can proceed after a failed surface has positively closed, never after a failed hide alone.
      await surface.adapter.command({ ...surface.identity, kind: "close" });
    }
  });
}
export function occludeBrowsers(): BrowserOcclusion {
  const lease = Symbol(); leases.add(lease);
  const pending = surfaces.size > 0;
  const ready = Promise.all([...surfaces.values()].map(apply)).then(() => undefined);
  const release = (): void => { if (!leases.delete(lease)) return; for (const surface of surfaces.values()) void apply(surface).catch(() => undefined); };
  return Object.assign(release,{ready,pending});
}
export function registerBrowserSurface(adapter: BrowserAdapter, identity: BrowserIdentity, fail: (error:unknown)=>void = () => undefined): { measure: (geometry: Omit<BrowserGeometry,"revision">) => void; close: () => void } {
  const surface: Surface = { adapter, identity, fail, geometry: { x: 0, y: 0, width: 0, height: 0, scale: 1, revision: 0, visible: false } };
  surfaces.set(identity.instanceId, surface);
  return {
    measure(geometry) { if (surfaces.get(identity.instanceId) !== surface) return; if((Object.keys(geometry) as (keyof typeof geometry)[]).every(key=>surface.geometry[key]===geometry[key]))return; surface.geometry = { ...geometry, revision: surface.geometry.revision }; void apply(surface).catch(() => undefined); },
    close() { surfaces.delete(identity.instanceId); void adapter.command({ ...identity, kind: "close" }).catch(() => undefined); },
  };
}
