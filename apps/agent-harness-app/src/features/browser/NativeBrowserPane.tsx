import { ArrowLeftIcon, ArrowRightIcon, ExternalLinkIcon, RefreshCwIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type {ReactNode} from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { native } from "../../native/Native";
import { newId } from "@agent-harness/core/BrowserInput";
import {nativeShellCommands,NativeShellCommandKind} from "./ShellCommands";
import {KeyHandler,resolveKey} from "../layout/KeyRouting";
import {chordOf} from "../layout/Keymap";
import type { BrowserAdapter, BrowserAction, BrowserState, BrowserPrompt } from "./Contract";
import { browserTransition } from "./Contract";
import { registerBrowserSurface } from "./Surface";
import {browserClip,mutationsMatter} from "./Geometry";
import { frameCoalescer } from "../../lib/ResizeHoldGate";
import { isResizeHolding } from "../../lib/ResizeHold";
import { webAddress,browserTitle,BROWSER_HOME_URL } from "./WebAddress";
import {automationAllocated} from "./Automation";
import { ProbeCounter, probeCount } from "../../lib/ResizeProbe";
import type {AutomationBinding} from "./Automation";
export type NativeBrowserPaneProps = { automation?:AutomationBinding; adapter: BrowserAdapter; scopeKey: string; paneId: string; apiOrigin: string; url?: string; visible: boolean; layoutRevision?: number; focused?:boolean; searchUrl?:string; homeUrl?:string; settings?:ReactNode; shellKeys?:readonly string[]; onNavigate: (url: string) => void; onTitle: (title: string) => void; onNewTab: (url: string) => void; onFocus?: () => void; onClose?: () => void; onPreview?:()=>void };
type RequestState = {phase:"none"}|{phase:"prompt";prompt:BrowserPrompt}|{phase:"choosing";prompt:Extract<BrowserPrompt,{kind:"download"}>};
export function NativeBrowserPane(props: NativeBrowserPaneProps) {
  return <NativeBrowserInstance key={JSON.stringify([props.scopeKey,props.paneId,props.apiOrigin])} {...props}/>;
}
function NativeBrowserInstance(props: NativeBrowserPaneProps) {
  const [generation,setGeneration] = useState(()=>props.automation?.instanceId??newId());
  const [state,setState] = useState<BrowserState>({ phase: "creating", instanceId: generation, seq: 0 });
  const [field,setField] = useState<{kind:"page"|"draft";text:string}>({kind:"page",text:props.url ?? ""});
  const text=field.text;
  const pageUrl=useRef(props.url ?? "");
  const observedUrl=useRef(props.url);
  const [notice,setNotice] = useState<string | null>(null);
  const [request,setRequest]=useState<RequestState>({phase:"none"});
  const [download,setDownload]=useState<{phase:"none"}|{phase:"running"|"completed"|"interrupted";requestId:string}>({phase:"none"});
  const content = useRef<HTMLDivElement>(null);
  const allocation=useRef<ReturnType<typeof registerBrowserSurface>|null>(null);const nativeFocused=useRef(false);
  const address = useRef<HTMLInputElement>(null);
  const current = useRef(props); current.current=props;
  const measureCurrent = useRef<() => void>(() => undefined);
  useEffect(() => {
    if(!props.visible){measureCurrent.current();return;}
    // Dock visibility events precede its cached panel DOM placement; measure the settled layout before showing.
    const frame=requestAnimationFrame(()=>measureCurrent.current());
    return ()=>cancelAnimationFrame(frame);
  }, [props.visible,props.layoutRevision]);
  useEffect(()=>{if(!props.visible&&request.phase!=="none")void props.adapter.command({...identity,kind:"cancel_request",requestId:request.prompt.requestId}).catch(error=>setNotice(String(error)));},[props.visible,request.phase!=="none"?request.prompt.requestId:null]);
  const identity = { scopeKey: props.scopeKey, paneId: props.paneId, instanceId: generation };
  const command = (action: BrowserAction): void => { void props.adapter.command({ ...identity, ...action }).catch(error => setNotice(String(error))); };
  useEffect(() => {
    const identity = { scopeKey: props.scopeKey, paneId: props.paneId, instanceId: generation };
    let lifecycle:"active"|"failed"|"disposed"="active";
    let lastSeq=0;
    const shellCommands=nativeShellCommands.register(identity);
    setState({ phase: "creating", instanceId: generation, seq: 0 });nativeFocused.current=false;setRequest({phase:"none"});setDownload({phase:"none"});setNotice(null);
    const unsubscribe=props.adapter.subscribe(fact => {
      if (lifecycle!=="active" || fact.instanceId!==generation || fact.scopeKey!==identity.scopeKey || fact.paneId!==identity.paneId || fact.seq<=lastSeq) return;
      lastSeq=fact.seq;
      setState(state=>browserTransition(state,fact));
      if(fact.kind==="prompt"){
        if(current.current.visible){if(nativeFocused.current)surface.deferFocus();void props.adapter.command({...identity,kind:"focus_shell"}).catch(()=>undefined);setRequest({phase:"prompt",prompt:fact.prompt});}
        else void props.adapter.command({...identity,kind:"cancel_request",requestId:fact.prompt.requestId}).catch(()=>undefined);
      }
      if(fact.kind==="request_closed")setRequest(request=>request.phase!=="none"&&request.prompt.requestId===fact.requestId?{phase:"none"}:request);
      if(fact.kind==="failed"||fact.kind==="closed"){shellCommands.stop();setRequest({phase:"none"});}
      if(fact.kind==="failed"){lifecycle="failed";surface.close();}
      if(fact.kind==="notice")setNotice(fact.message);
      if(fact.kind==="download"){setDownload({phase:fact.phase,requestId:fact.requestId});setNotice(`Download ${fact.phase}`);}
      if(fact.kind==="snapshot") {
        if(/^https?:\/\//i.test(fact.snapshot.url)){pageUrl.current=fact.snapshot.url;setField(field=>field.kind==="draft"?field:{kind:"page",text:fact.snapshot.url});current.current.onNavigate(fact.snapshot.url);}
        current.current.onTitle(fact.snapshot.title||browserTitle(fact.snapshot.url));
      }
      if(fact.kind==="new_tab")current.current.onNewTab(fact.url);
      if(fact.kind==="focused"&&current.current.visible){nativeFocused.current=true;setField({kind:"page",text:pageUrl.current});current.current.onFocus?.();}
      if(fact.kind==="blurred")nativeFocused.current=false;
      if(fact.kind==="shell_key"){
        const route=resolveKey(fact,{terminalFocused:false,browserFocused:true,dialogOpen:document.querySelector("[role=dialog]")!==null,editableFocused:false});
        if(route.handler===KeyHandler.Dock&&route.command)void shellCommands.request(NativeShellCommandKind.Dock,fact.seq,route.command).catch(error=>setNotice(String(error)));
        if(route.handler===KeyHandler.App){const chord=chordOf(fact);if(chord==="Ctrl+K")surface.deferFocus();if(chord==="Ctrl+K"||chord==="Ctrl+B")void shellCommands.request(chord==="Ctrl+K"?NativeShellCommandKind.Palette:NativeShellCommandKind.Sidebar,fact.seq).catch(error=>setNotice(String(error)));}
      }
      if(fact.kind==="shortcut") {
        if(document.querySelector("[role=dialog]"))return;
        if(fact.action==="palette")surface.deferFocus();
        if(fact.action==="palette"||fact.action==="sidebar")void shellCommands.request(fact.action==="palette"?NativeShellCommandKind.Palette:NativeShellCommandKind.Sidebar,fact.seq).catch(error=>setNotice(String(error)));
        else if(fact.action==="address"){address.current?.focus();address.current?.select();} else if(fact.action==="close")current.current.onClose?.(); else current.current.onNewTab(current.current.homeUrl??BROWSER_HOME_URL);
      }
    });
    const surface=registerBrowserSurface(props.adapter,identity,error=>{if(lifecycle==="active"){lifecycle="failed";shellCommands.stop();setRequest({phase:"none"});setState({phase:"failed",instanceId:generation,seq:0,error:String(error)});}},error=>{if(lifecycle==="active")setNotice(String(error));});
    allocation.current=surface;
    const measureNow=():void=>{ probeCount(ProbeCounter.NativeMeasure);const element=content.current;if(!element)return;const rect=element.getBoundingClientRect();const shown=element.isConnected&&element.checkVisibility()&&current.current.visible&&document.visibilityState!=="hidden"&&rect.width>0&&rect.height>0;surface.measure({x:rect.x,y:rect.y,width:rect.width,height:rect.height,scale:window.devicePixelRatio,visible:shown,clip:browserClip(element)}); };
    // While a panel drag holds (lib/ResizeHold.ts) nothing is measured: the surface hides the native view once, and calls `settle` after the drag. The observers below only schedule one measure per frame.
    const measure=():void=>{if(!isResizeHolding())measureNow();};
    const frame=frameCoalescer(measure);
    const schedule=():void=>{if(!isResizeHolding())frame.schedule();};
    surface.onSettle(measureNow);
    measureCurrent.current=measure;
    let initialUrl=current.current.homeUrl??BROWSER_HOME_URL;
    try { initialUrl=webAddress(current.current.url || initialUrl); } catch(error) { setNotice(String(error)); }
    void props.adapter.command({ ...identity, kind: "create", url: initialUrl, apiOrigin: props.apiOrigin,shellKeys:props.shellKeys,automationActionId:props.automation?.actionId, geometry:{x:0,y:0,width:0,height:0,scale:window.devicePixelRatio,revision:0,visible:false} }).then(()=>{measureNow();if(props.automation)automationAllocated(props.automation.actionId);}).catch(error=>{if(lifecycle==="active"){lifecycle="failed";shellCommands.stop();surface.close();setState({phase:"failed",instanceId:generation,seq:0,error:String(error)});}});
    const observer=new ResizeObserver(schedule);if(content.current){observer.observe(content.current);const owner=content.current.closest(".main-surface");if(owner)observer.observe(owner);}
    const styles=new MutationObserver(records=>{if(mutationsMatter(records))schedule();});for(let owner=content.current?.parentElement;owner;owner=owner.parentElement)styles.observe(owner,{attributes:true,attributeFilter:["class","style"],attributeOldValue:true});
    let scaleQuery=window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    const scaleChanged=():void=>{scaleQuery.removeEventListener("change",scaleChanged);measureNow();scaleQuery=window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);scaleQuery.addEventListener("change",scaleChanged);};
    scaleQuery.addEventListener("change",scaleChanged);
    window.addEventListener("resize",schedule);window.addEventListener("scroll",schedule,true);document.addEventListener("visibilitychange",measure);
    return ()=>{lifecycle="disposed";if(allocation.current===surface)allocation.current=null;shellCommands.stop();measureCurrent.current=()=>undefined;frame.cancel();unsubscribe();observer.disconnect();styles.disconnect();scaleQuery.removeEventListener("change",scaleChanged);window.removeEventListener("resize",schedule);window.removeEventListener("scroll",schedule,true);document.removeEventListener("visibilitychange",measure);surface.close();};
  },[props.adapter,props.scopeKey,props.paneId,props.apiOrigin,generation]);
  useEffect(()=>{if(props.automation||!props.focused||!props.visible||state.phase!=="live"){allocation.current?.cancelFocus();return;}const frame=requestAnimationFrame(()=>allocation.current?.focus());return()=>cancelAnimationFrame(frame);},[props.focused,props.visible,state.phase,generation,props.automation]);
  useEffect(()=>{if(props.shellKeys)command({kind:"keys",shellKeys:props.shellKeys});},[props.shellKeys,generation]);
  useEffect(()=>{
    if(props.url===observedUrl.current)return;observedUrl.current=props.url;
    if(!props.url||props.url===pageUrl.current)return;
    try{command({kind:"navigate",url:webAddress(props.url)});}catch(error){setNotice(String(error));}
  },[props.url]);
  const takeover=():void=>{if(props.automation)void props.adapter.automation?.takeover(props.automation.instanceId).catch(error=>setNotice(String(error)));};
  const snapshot=state.phase==="live"?state.snapshot:null;
  const navigate=():void=>{try{command({kind:"navigate",url:webAddress(text,props.searchUrl)});setField({kind:"page",text:webAddress(text,props.searchUrl)});setNotice(null);}catch(error){setNotice(String(error));}};
  const cancelRequest=():void=>{if(request.phase!=="none")command({kind:"cancel_request",requestId:request.prompt.requestId});};
  const acceptRequest=():void=>{
    if(request.phase!=="prompt")return;
    const prompt=request.prompt;
    if(prompt.kind==="permission"){command({kind:"resolve_permission",requestId:prompt.requestId,allow:true});return;}
    setRequest({phase:"choosing",prompt});
    if(!props.adapter.saveDownload){cancelRequest();setNotice("Saving downloads is unavailable in this runtime");return;}
    void props.adapter.saveDownload(identity,prompt.requestId,prompt.filename).catch(error=>{setNotice(String(error));command({kind:"cancel_request",requestId:prompt.requestId});});
  };
  return <section aria-label="Browser" data-native-browser-pane data-native-browser-phase={state.phase} data-native-browser-title={snapshot?.title ?? ""} data-native-browser-visible={props.visible} className="flex h-full min-h-0 min-w-0 flex-col" onPointerDownCapture={takeover} onKeyDownCapture={takeover} onFocusCapture={event=>{if(event.currentTarget.contains(event.target)){nativeFocused.current=false;allocation.current?.cancelFocus();void props.adapter.command({...identity,kind:"focus_shell"}).catch(()=>undefined);}}} onKeyDown={event=>{if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==="l"){event.preventDefault();address.current?.select();}if(event.key==="Escape")command({kind:"stop"});}}>
    <form className="flex h-(--chrome-height) shrink-0 items-center gap-1 overflow-x-auto [scrollbar-width:none] border-b px-1 [&_button]:size-(--chrome-control-height) [&_button]:shrink-0" onSubmit={event=>{event.preventDefault();navigate();}}>
      <Button type="button" variant="ghost" size="icon-sm" aria-label="Back" disabled={!snapshot?.canBack} onClick={()=>command({kind:"back"})}><ArrowLeftIcon/></Button>
      <Button type="button" variant="ghost" size="icon-sm" aria-label="Forward" disabled={!snapshot?.canForward} onClick={()=>command({kind:"forward"})}><ArrowRightIcon/></Button>
      <Button type="button" variant="ghost" size="icon-sm" aria-label={snapshot?.phase==="loading"?"Stop":"Reload"} onClick={()=>command({kind:snapshot?.phase==="loading"?"stop":"reload"})}>{snapshot?.phase==="loading"?<XIcon/>:<RefreshCwIcon/>}</Button>
      {snapshot?.favicon?<img alt="" aria-hidden src={snapshot.favicon} className="size-4 shrink-0"/>:null}
      <input ref={address} aria-label="Address" className="h-(--chrome-control-height) min-w-20 flex-1 rounded border bg-background px-2 text-sm" value={text} onChange={event=>setField({kind:"draft",text:event.target.value})} placeholder="Address or search" spellCheck={false}/>
      {props.settings}
      <Button type="button" variant="ghost" size="icon-sm" aria-label="Open externally" onClick={()=>{try{void native.openExternal(webAddress(text,props.searchUrl)).catch(error=>setNotice(String(error)));}catch(error){setNotice(String(error));}}}><ExternalLinkIcon/></Button>
    </form>
    {notice||snapshot?.error?<p role="status" className="border-b px-2 text-xs">{notice??snapshot?.error}{download.phase==="running"?<Button variant="ghost" onClick={()=>command({kind:"cancel_download",requestId:download.requestId})}>Cancel download</Button>:null}</p>:null}
    {state.phase==="failed"?<p role="alert" className="p-3 text-sm">{state.error} {props.automation?null:<Button onClick={()=>setGeneration(newId())}>Retry browser</Button>}{props.onPreview?<Button variant="outline" onClick={props.onPreview}>Use local preview</Button>:null}</p>:null}
    <div ref={content} data-native-browser-content className="min-h-0 flex-1" onPointerDown={()=>allocation.current?.focus()}>{state.phase==="live"?<p aria-hidden="true" className="p-3 text-sm text-muted-foreground">Browser content is hidden while an overlay overlaps this pane.</p>:null}</div>
    <Dialog open={request.phase!=="none"} onOpenChange={open=>{if(!open)cancelRequest();}}>
      <DialogContent>
        <DialogTitle>{request.phase!=="none"&&request.prompt.kind==="download"?"Save download?":"Website permission"}</DialogTitle>
        <DialogDescription className="break-all">{request.phase!=="none"?request.prompt.url:""}</DialogDescription>
        {request.phase!=="none"?<p>{request.prompt.kind==="download"?request.prompt.filename:`Allow ${request.prompt.permission} for this request?`}</p>:null}
        <DialogFooter><Button variant="outline" disabled={request.phase==="choosing"} onClick={cancelRequest}>Cancel</Button><Button disabled={request.phase!=="prompt"} onClick={acceptRequest}>{request.phase!=="none"&&request.prompt.kind==="download"?"Choose file…":"Allow once"}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  </section>;
}
