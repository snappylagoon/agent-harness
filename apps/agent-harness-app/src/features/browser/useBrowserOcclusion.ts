import { useLayoutEffect, useRef, useState } from "react";
import { hasBrowserSurfaces, occludeBrowsers } from "./Surface";
import type { BrowserOcclusion } from "./Surface";
const OverlayPhase = { Closed: "closed", Hiding: "hiding", Visible: "visible", Closing: "closing" } as const;
type OverlayPhase = typeof OverlayPhase[keyof typeof OverlayPhase];
/** Closed -> hiding (native acknowledgement) -> visible -> closing (animation complete) -> closed.
 * Cancellation/unmount releases only this allocation; reopening during close retains it. */
export function useBrowserOcclusion(desiredOpen: boolean): { open: boolean; managed: boolean; complete: (open:boolean)=>void } {
  const [phase,setPhase] = useState<OverlayPhase>(OverlayPhase.Closed);
  const phaseRef=useRef(phase);const desired=useRef(desiredOpen);desired.current=desiredOpen;
  const resource=useRef<{id:symbol;lease:BrowserOcclusion}|null>(null);
  const transition=(next:OverlayPhase):void=>{phaseRef.current=next;setPhase(next);};
  const release=():void=>{resource.current?.lease();resource.current=null;transition(OverlayPhase.Closed);};
  useLayoutEffect(()=>{
    if(desiredOpen){
      if(resource.current!==null){transition(OverlayPhase.Visible);return;}
      const allocation={id:Symbol(),lease:occludeBrowsers()};resource.current=allocation;
      if(!allocation.lease.pending){transition(OverlayPhase.Visible);return;}
      transition(OverlayPhase.Hiding);
      void allocation.lease.ready.then(()=>{if(resource.current===allocation&&desired.current)transition(OverlayPhase.Visible);}).catch(()=>{ /* Keep the overlay closed when native hide/close could not be acknowledged. */ });
    }else if(resource.current!==null){
      if(phaseRef.current===OverlayPhase.Hiding)release();else transition(OverlayPhase.Closing);
    }
  },[desiredOpen]);
  useLayoutEffect(()=>()=>{resource.current?.lease();resource.current=null;},[]);
  return {open:desiredOpen&&phase===OverlayPhase.Visible,managed:hasBrowserSurfaces()||(resource.current?.lease.pending??false),complete(open){if(!open&&!desired.current)release();}};
}
