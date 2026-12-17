import type { BrowserAdapter, BrowserGeometry, BrowserIdentity } from "./Contract";
import { isResizeHolding, ResizeHoldState, subscribeResizeHold } from "../../lib/ResizeHold";
import { ProbeCounter, probeCount } from "../../lib/ResizeProbe";
type Surface = { adapter: BrowserAdapter; identity: BrowserIdentity; geometry: BrowserGeometry; fail: (error: unknown) => void; focusError:(error:unknown)=>void; lifecycle:{phase:"active"}|{phase:"closing";ack:Promise<void>};focusIntent:"idle"|"requested";settle?:()=>void };
/** One shell-owned allocation registry. A lease also covers surfaces created while an overlay is open. */
const surfaces = new Map<string, Surface>();
export type BrowserOverlayRect = {x:number;y:number;width:number;height:number};
const leases = new Map<symbol,BrowserOverlayRect|null>();
export const hasBrowserSurfaces = (): boolean => surfaces.size > 0;
export type BrowserOcclusion = (() => void) & { ready: Promise<void>; pending: boolean; update(bounds:BrowserOverlayRect):Promise<void> };
const intersects=(a:BrowserOverlayRect,b:BrowserOverlayRect):boolean=>a.width>0&&a.height>0&&b.width>0&&b.height>0&&a.x<b.x+b.width&&b.x<a.x+a.width&&a.y<b.y+b.height&&b.y<a.y+a.height;
const covered=(surface:Surface):boolean=>[...leases.values()].some(bounds=>bounds===null||intersects(bounds,surface.geometry));
function closeSurface(surface:Surface):Promise<void>{
 if(surface.lifecycle.phase==="closing")return surface.lifecycle.ack;
 // Queue close immediately: a replacement mount may enqueue create in this same React effect commit.
 let request:Promise<void>;try{request=surface.adapter.command({...surface.identity,kind:"close"});}catch(error){request=Promise.reject(error);}
 const ack=request.then(()=>{if(surfaces.get(surface.identity.instanceId)===surface)surfaces.delete(surface.identity.instanceId);});
 surface.lifecycle={phase:"closing",ack};return ack;
}
function apply(surface: Surface): Promise<void> {
  if(surface.lifecycle.phase==="closing")return surface.lifecycle.ack;
  probeCount(ProbeCounter.NativeGeometryIpc);
  surface.geometry = { ...surface.geometry, revision: surface.geometry.revision + 1 };
  const revision=surface.geometry.revision;
  return surface.adapter.command({ ...surface.identity, kind: "geometry", geometry: { ...surface.geometry, visible: surface.geometry.visible && !covered(surface) } }).catch(async error => {
    if (surfaces.get(surface.identity.instanceId) === surface) {
      if(surface.lifecycle.phase==="closing")return surface.lifecycle.ack;
      const ack=closeSurface(surface);surface.fail(error);
      // An overlay can proceed after a failed surface has positively closed, never after a failed hide alone.
      await ack;
    }
  }).then(async()=>{
    if(surfaces.get(surface.identity.instanceId)!==surface||surface.lifecycle.phase!=="active"||surface.geometry.revision!==revision||surface.focusIntent!=="requested"||!surface.geometry.visible||covered(surface))return;
    try{await surface.adapter.command({...surface.identity,kind:"focus"});if(surface.geometry.revision===revision)surface.focusIntent="idle";}catch(error){if(surface.lifecycle.phase==="active"&&surface.geometry.revision===revision&&surface.geometry.visible&&!covered(surface))surface.focusError(error);}
  });
}
export function occludeBrowsers(bounds:BrowserOverlayRect|null=null): BrowserOcclusion {
  const lease = Symbol(); leases.set(lease,bounds);
  const pending = surfaces.size > 0;
  const ready = Promise.all([...surfaces.values()].map(apply)).then(() => undefined);
  const release = (): void => { if (!leases.delete(lease)) return; for (const surface of surfaces.values()) void apply(surface).catch(() => undefined); };
  return Object.assign(release,{ready,pending,update(bounds:BrowserOverlayRect){if(!leases.has(lease))return Promise.resolve();leases.set(lease,bounds);return Promise.all([...surfaces.values()].map(apply)).then(()=>undefined);}});
}
// A panel drag (lib/ResizeHold.ts) moves the browser's rectangle every frame. The native view is hidden once when the drag starts (one occlusion lease: one geometry message
// per surface) and not moved while it lasts. When the drag ends, in the next frame (the dock is laid out by then), each surface measures its pane once through its `settle`
// hook, and then the lease is released: one burst. A drag that starts again before that frame keeps the lease.
let holdLease:BrowserOcclusion|null=null,stopHoldWatch:(()=>void)|null=null;
function onHold(state:ResizeHoldState):void{
 if(state===ResizeHoldState.Holding){if(holdLease===null&&surfaces.size>0)holdLease=occludeBrowsers();return;}
 if(holdLease===null)return;
 requestAnimationFrame(()=>{
  if(holdLease===null||isResizeHolding())return;
  for(const surface of surfaces.values())surface.settle?.();
  const lease=holdLease;holdLease=null;lease();
 });
}
function watchHold():void{
 if(stopHoldWatch===null)stopHoldWatch=subscribeResizeHold(onHold);
 else if(surfaces.size===0){stopHoldWatch();stopHoldWatch=subscribeResizeHold(onHold);}
}
export function registerBrowserSurface(adapter: BrowserAdapter, identity: BrowserIdentity, fail: (error:unknown)=>void = () => undefined, focusError:(error:unknown)=>void = fail): { measure: (geometry: Omit<BrowserGeometry,"revision">) => void; close: () => void; focus:()=>void;deferFocus:()=>void;cancelFocus:()=>void;onSettle:(measure:()=>void)=>void } {
  const surface: Surface = { adapter, identity, fail,focusError,lifecycle:{phase:"active"},focusIntent:"idle", geometry: { x: 0, y: 0, width: 0, height: 0, scale: 1, revision: 0, visible: false } };
  watchHold();
  surfaces.set(identity.instanceId, surface);
  if(isResizeHolding()&&holdLease===null)holdLease=occludeBrowsers();
  return {
    onSettle(measure){surface.settle=measure;},
    measure(geometry) { if (surfaces.get(identity.instanceId) !== surface||surface.lifecycle.phase!=="active") return; if((Object.keys(geometry) as (keyof typeof geometry)[]).every(key=>key==="clip"?JSON.stringify(surface.geometry.clip)===JSON.stringify(geometry.clip):surface.geometry[key]===geometry[key]))return; surface.geometry = { ...geometry, revision: surface.geometry.revision }; void apply(surface).catch(() => undefined); },
    close() { void closeSurface(surface).catch(() => undefined); },
    focus(){surface.focusIntent="requested";void apply(surface).catch(()=>undefined);},
    deferFocus(){surface.focusIntent="requested";},
    cancelFocus(){surface.focusIntent="idle";},
  };
}
