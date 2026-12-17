import {useLayoutEffect,useRef,useState} from "react";
import type {RefObject,CSSProperties} from "react";
import {hasBrowserSurfaces,occludeBrowsers} from "./Surface";
import { createHoldGate } from "../../lib/ResizeHoldGate";
import { ProbeCounter, probeCount } from "../../lib/ResizeProbe";
import type {BrowserOcclusion} from "./Surface";
const BoxPhase={Hiding:"hiding",Visible:"visible"} as const;
/** Fixed bars/widgets reserve only their measured overlap. Retain the allocation through moves and stale acknowledgements. */
export function useBrowserOverlayBox(ref:RefObject<HTMLElement|null>,revision:unknown):CSSProperties{
 const[phase,setPhase]=useState<typeof BoxPhase[keyof typeof BoxPhase]>(()=>hasBrowserSurfaces()?BoxPhase.Hiding:BoxPhase.Visible);
 const allocation=useRef<BrowserOcclusion|null>(null),epoch=useRef(0);
 const focused=useRef<HTMLElement|null>(null);
 useLayoutEffect(()=>{
  let active=true;
  const measure=()=>{
   probeCount(ProbeCounter.NativeMeasure);
   const element=ref.current;if(!element){allocation.current?.();allocation.current=null;epoch.current++;setPhase(BoxPhase.Visible);return;}const rect=element.getBoundingClientRect();const current=++epoch.current;
   if(document.activeElement instanceof HTMLElement&&element.contains(document.activeElement))focused.current=document.activeElement;
   if(hasBrowserSurfaces())setPhase(BoxPhase.Hiding);
   const bounds={x:rect.x,y:rect.y,width:rect.width,height:rect.height};
   const lease=allocation.current??occludeBrowsers(bounds);allocation.current=lease;
   void lease.update(bounds).then(()=>{if(active&&current===epoch.current){setPhase(BoxPhase.Visible);}}).catch(()=>{ /* Keep the overlay hidden when native hide/close fails. */ });
  };
  // During a panel drag (lib/ResizeHold.ts) the native views are already hidden once: the box is measured when the drag ends, not per frame.
  const gate=createHoldGate(measure),again=()=>gate.request();
  measure();const observer=new ResizeObserver(again);if(ref.current)observer.observe(ref.current);
  window.addEventListener("resize",again);window.addEventListener("scroll",again,true);
  return()=>{active=false;epoch.current++;observer.disconnect();gate.dispose();window.removeEventListener("resize",again);window.removeEventListener("scroll",again,true);};
 },[ref,revision]);
 useLayoutEffect(()=>()=>{allocation.current?.();allocation.current=null;epoch.current++;},[]);
 useLayoutEffect(()=>{if(phase===BoxPhase.Visible&&focused.current){const target=focused.current;focused.current=null;if(target.isConnected&&(document.activeElement===document.body||document.activeElement===target))target.focus();}},[phase]);
 return phase===BoxPhase.Visible?{}:{visibility:"hidden"};
}
