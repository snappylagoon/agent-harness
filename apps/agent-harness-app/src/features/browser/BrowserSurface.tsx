import { useEffect,useState } from "react";
import { Button } from "@/components/ui/button";
import { BrowserPane } from "./BrowserPane";
import { NativeBrowserPane } from "./NativeBrowserPane";
import { useBrowserRuntime } from "./BrowserRuntime";
import { browserTitle,BROWSER_SEARCH } from "./WebAddress";
import {BrowserSettings} from "./BrowserSettings";
type Props={scopeKey:string;paneId:string;url?:string;visible:boolean;focused?:boolean;layoutRevision:number;onNavigate:(url:string)=>void;onTitle:(title:string)=>void;onNewTab:(url:string)=>void;onFocus:()=>void;onClose:()=>void};
/** Desktop native content and plain-web local preview are explicit capabilities, with separate URL policies. */
export function BrowserSurface(props:Props){
  const runtime=useBrowserRuntime();const[mode,setMode]=useState<"native"|"preview">("native");
  const preview=runtime.kind==="preview"||mode==="preview";
  useEffect(()=>{if(preview)props.onTitle(browserTitle(props.url??""));},[preview,props.url,props.onTitle]);
  if(runtime.kind==="paused")return <p role="status" className="p-3 text-sm">Browser paused while the backend restarts.</p>;
  if(runtime.kind==="native"&&mode==="native")return <NativeBrowserPane {...props} adapter={runtime.adapter} apiOrigin={runtime.apiOrigin} shellKeys={runtime.shellKeys} searchUrl={BROWSER_SEARCH[runtime.search].search} homeUrl={BROWSER_SEARCH[runtime.search].home} settings={<BrowserSettings search={runtime.search} onSearch={runtime.setSearch}/>} onPreview={()=>setMode("preview")}/>;
  return <section className="flex h-full min-h-0 flex-col"><p role="status" className="border-b px-2 text-xs">Local preview. Full web browsing requires the Windows desktop native runtime.{runtime.kind==="native"?<Button variant="ghost" onClick={()=>setMode("native")}>Retry native browser</Button>:null}</p><BrowserPane url={props.url} onNavigate={props.onNavigate}/></section>;
}
