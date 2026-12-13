import { createContext,useContext,useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { useConnection } from "../../client/ClientProvider";
import { native } from "../../native/Native";
import type { BrowserAdapter } from "./Contract";
import {activeBindings,subscribeBindings} from "../layout/Keymap";
import {useMemo} from "react";
import {usePluginState} from "../../lib/PluginState";
import {BrowserSearch} from "./WebAddress";

type BrowserRuntime = {kind:"native";adapter:BrowserAdapter;apiOrigin:string;shellKeys:readonly string[];search:BrowserSearch;setSearch:(search:BrowserSearch)=>void}|{kind:"paused"}|{kind:"preview"};
const Context=createContext<BrowserRuntime>({kind:"preview"});
/** One existing endpoint-metadata subscription for the route-owned workspace, never a per-pane host stream. */
export function BrowserRuntimeProvider({children,scopeKey="global"}:{children:ReactNode;scopeKey?:string}){
  const connection=useConnection(),swap=connection.swap;
  const bindings=useSyncExternalStore(subscribeBindings,activeBindings,activeBindings);const shellKeys=useMemo(()=>["Ctrl+B","Ctrl+K",...Object.values(bindings)],[bindings]);
  const [storedSearch,setSearch]=usePluginState<unknown>("app",`browser.search.${scopeKey}`,BrowserSearch.Brave);
  const search=storedSearch===BrowserSearch.Google?BrowserSearch.Google:BrowserSearch.Brave;
  const endpoint=useSyncExternalStore(notify=>swap?.onChange(()=>notify())??(()=>undefined),()=>{
    if(swap?.pending())return "pending";
    // Only the origin is a native exclusion rule. Never read or deliver the endpoint token.
    try {const value=swap?.endpoint?.().baseUrl;return value?new URL(value).origin:"";}catch{return "";}
  },()=>"");
  const adapter=native.browser();
  const value:BrowserRuntime=endpoint==="pending"?{kind:"paused"}:connection.mode==="tauri"&&adapter&&endpoint?{kind:"native",adapter,apiOrigin:endpoint,shellKeys,search,setSearch}:{kind:"preview"};
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
export const useBrowserRuntime=():BrowserRuntime=>useContext(Context);
