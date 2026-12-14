/** The trusted desktop transport. Credentials resolve privately into the existing SDK ref, never into descriptor events. */
import { Channel,invoke } from "@tauri-apps/api/core";
import type { ManagedDesktopConnectionPort,ManagedDesktopEvent } from "../sidecar/Managed";
export const ManagedDesktopCommand={Bootstrap:"managed_desktop_bootstrap",Resolve:"managed_desktop_resolve",Observe:"managed_desktop_observe",Ack:"managed_desktop_ack",Connect:"managed_desktop_connect",Disconnect:"managed_desktop_disconnect",Shutdown:"managed_desktop_shutdown"}as const;
export function nativeManagedDesktop():ManagedDesktopConnectionPort{
  return {
    bootstrap:()=>invoke(ManagedDesktopCommand.Bootstrap),
    resolve:(offer)=>invoke(ManagedDesktopCommand.Resolve,{offer}),
    observe:(offer)=>invoke(ManagedDesktopCommand.Observe,{offer}),
    acknowledge:(offer)=>invoke(ManagedDesktopCommand.Ack,{offer}),
    shutdown:()=>invoke(ManagedDesktopCommand.Shutdown),
    async connect(receive){
      const facts=new Channel<ManagedDesktopEvent>();facts.onmessage=receive;
      await invoke(ManagedDesktopCommand.Connect,{facts});
      return async()=>{facts.onmessage=()=>undefined;await invoke(ManagedDesktopCommand.Disconnect);};
    },
  };
}
