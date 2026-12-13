import { ArrowLeftIcon, ArrowRightIcon, ExternalLinkIcon, RefreshCwIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { native } from "../../native/Native";
import type { BrowserAdapter, BrowserCommand, BrowserState } from "./Contract";
import { browserTransition } from "./Contract";
import { registerBrowserSurface } from "./Surface";
import { webAddress } from "./WebAddress";
export type NativeBrowserPaneProps = { adapter: BrowserAdapter; scopeKey: string; paneId: string; apiOrigin: string; url?: string; visible: boolean; layoutRevision?: number; onNavigate: (url: string) => void; onTitle: (title: string) => void; onNewTab: (url: string) => void; onFocus?: () => void; onClose?: () => void };
export function NativeBrowserPane(props: NativeBrowserPaneProps) {
  return <NativeBrowserInstance key={JSON.stringify([props.scopeKey,props.paneId,props.apiOrigin])} {...props}/>;
}
function NativeBrowserInstance(props: NativeBrowserPaneProps) {
  const [generation,setGeneration] = useState(() => crypto.randomUUID());
  const [state,setState] = useState<BrowserState>({ phase: "creating", instanceId: generation, seq: 0 });
  const [field,setField] = useState<{kind:"page"|"draft";text:string}>({kind:"page",text:props.url ?? ""});
  const text=field.text;
  const pageUrl=useRef(props.url ?? "");
  const [notice,setNotice] = useState<string | null>(null);
  const content = useRef<HTMLDivElement>(null);
  const address = useRef<HTMLInputElement>(null);
  const current = useRef(props); current.current=props;
  const measureCurrent = useRef<() => void>(() => undefined);
  useEffect(() => {
    if(!props.visible){measureCurrent.current();return;}
    // Dock visibility events precede its cached panel DOM placement; measure the settled layout before showing.
    const frame=requestAnimationFrame(()=>measureCurrent.current());
    return ()=>cancelAnimationFrame(frame);
  }, [props.visible,props.layoutRevision]);
  const identity = { scopeKey: props.scopeKey, paneId: props.paneId, instanceId: generation };
  const command = (action: Omit<BrowserCommand,"scopeKey"|"paneId"|"instanceId">): void => { void props.adapter.command({ ...identity, ...action } as BrowserCommand).catch(error => setNotice(String(error))); };
  useEffect(() => {
    const identity = { scopeKey: props.scopeKey, paneId: props.paneId, instanceId: generation };
    let live=true;
    let lastSeq=0;
    setState({ phase: "creating", instanceId: generation, seq: 0 });
    const unsubscribe=props.adapter.subscribe(fact => {
      if (!live || fact.instanceId!==generation || fact.scopeKey!==identity.scopeKey || fact.paneId!==identity.paneId || fact.seq<=lastSeq) return;
      lastSeq=fact.seq;
      setState(state=>browserTransition(state,fact));
      if(fact.kind==="snapshot") {
        if(/^https?:\/\//i.test(fact.snapshot.url)){pageUrl.current=fact.snapshot.url;setField(field=>field.kind==="draft"?field:{kind:"page",text:fact.snapshot.url});current.current.onNavigate(fact.snapshot.url);}
        if(fact.snapshot.title)current.current.onTitle(fact.snapshot.title);
      }
      if(fact.kind==="new_tab")current.current.onNewTab(fact.url);
      if(fact.kind==="focused")current.current.onFocus?.();
      if(fact.kind==="shortcut") { if(fact.action==="address")address.current?.select(); else if(fact.action==="close")current.current.onClose?.(); else current.current.onNewTab("https://example.com/"); }
    });
    const surface=registerBrowserSurface(props.adapter,identity,error=>{if(live)setState({phase:"failed",instanceId:generation,seq:0,error:String(error)});});
    const measure=():void=>{ const element=content.current;if(!element)return;const rect=element.getBoundingClientRect();const shown=element.isConnected&&element.checkVisibility()&&current.current.visible&&document.visibilityState!=="hidden"&&rect.width>0&&rect.height>0;surface.measure({x:rect.x,y:rect.y,width:rect.width,height:rect.height,scale:window.devicePixelRatio,visible:shown}); };
    measureCurrent.current=measure;
    let initialUrl="https://example.com/";
    try { initialUrl=webAddress(current.current.url || initialUrl); } catch(error) { setNotice(String(error)); }
    void props.adapter.command({ ...identity, kind: "create", url: initialUrl, apiOrigin: props.apiOrigin, geometry:{x:0,y:0,width:0,height:0,scale:window.devicePixelRatio,revision:0,visible:false} }).then(measure).catch(error=>{if(live)setState({phase:"failed",instanceId:generation,seq:0,error:String(error)});});
    const observer=new ResizeObserver(measure);if(content.current)observer.observe(content.current);
    let scaleQuery=window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    const scaleChanged=():void=>{scaleQuery.removeEventListener("change",scaleChanged);measure();scaleQuery=window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);scaleQuery.addEventListener("change",scaleChanged);};
    scaleQuery.addEventListener("change",scaleChanged);
    window.addEventListener("resize",measure);window.addEventListener("scroll",measure,true);document.addEventListener("visibilitychange",measure);
    return ()=>{live=false;measureCurrent.current=()=>undefined;unsubscribe();observer.disconnect();scaleQuery.removeEventListener("change",scaleChanged);window.removeEventListener("resize",measure);window.removeEventListener("scroll",measure,true);document.removeEventListener("visibilitychange",measure);surface.close();};
  },[props.adapter,props.scopeKey,props.paneId,props.apiOrigin,generation]);
  const snapshot=state.phase==="live"?state.snapshot:null;
  const navigate=():void=>{try{command({kind:"navigate",url:webAddress(text)} as BrowserCommand);setField({kind:"page",text:webAddress(text)});setNotice(null);}catch(error){setNotice(String(error));}};
  return <section aria-label="Browser" data-native-browser-pane data-native-browser-phase={state.phase} data-native-browser-title={snapshot?.title ?? ""} data-native-browser-visible={props.visible} className="flex h-full min-h-0 min-w-0 flex-col" onKeyDown={event=>{if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==="l"){event.preventDefault();address.current?.select();}if(event.key==="Escape")command({kind:"stop"});}}>
    <form className="flex h-(--chrome-height) shrink-0 items-center gap-1 overflow-x-auto [scrollbar-width:none] border-b px-1 [&_button]:size-(--chrome-control-height) [&_button]:shrink-0" onSubmit={event=>{event.preventDefault();navigate();}}>
      <Button type="button" variant="ghost" size="icon-sm" aria-label="Back" disabled={!snapshot?.canBack} onClick={()=>command({kind:"back"})}><ArrowLeftIcon/></Button>
      <Button type="button" variant="ghost" size="icon-sm" aria-label="Forward" disabled={!snapshot?.canForward} onClick={()=>command({kind:"forward"})}><ArrowRightIcon/></Button>
      <Button type="button" variant="ghost" size="icon-sm" aria-label={snapshot?.phase==="loading"?"Stop":"Reload"} onClick={()=>command({kind:snapshot?.phase==="loading"?"stop":"reload"})}>{snapshot?.phase==="loading"?<XIcon/>:<RefreshCwIcon/>}</Button>
      <input ref={address} aria-label="Address" className="h-(--chrome-control-height) min-w-20 flex-1 rounded border bg-background px-2 text-sm" value={text} onChange={event=>setField({kind:"draft",text:event.target.value})} onBlur={()=>setField({kind:"page",text:pageUrl.current})} placeholder="Address or search" spellCheck={false}/>
      <Button type="button" variant="ghost" size="icon-sm" aria-label="Open externally" onClick={()=>{try{void native.openExternal(webAddress(text));}catch(error){setNotice(String(error));}}}><ExternalLinkIcon/></Button>
    </form>
    {notice||snapshot?.error?<p role="alert" className="border-b px-2 text-xs">{notice??snapshot?.error}</p>:null}
    {state.phase==="failed"?<p role="alert" className="p-3 text-sm">{state.error} <Button onClick={()=>setGeneration(crypto.randomUUID())}>Retry browser</Button></p>:null}
    <div ref={content} data-native-browser-content className="min-h-0 flex-1" onPointerDown={()=>command({kind:"focus"})}/>
  </section>;
}
