import {expect,test} from "bun:test";
import {MemoryBus,EventType} from "@agent-harness/event-bus";
import {createNativeShellCommands,NativeShellCommandKind} from "@/features/browser/ShellCommands";
const settle=()=>new Promise(resolve=>setTimeout(resolve,0));
test("native shell commands reject duplicate delivery, disposed sources and replay after owner remount",async()=>{
 const bus=new MemoryBus({retention:{maxEvents:64}}),commands=createNativeShellCommands(bus);let calls=0;
 const source=commands.register({scopeKey:"owned",paneId:"one",instanceId:"instance"});
 let stop=commands.listen(NativeShellCommandKind.Palette,()=>calls++);
 await source.request(NativeShellCommandKind.Palette,1);await settle();expect(calls).toBe(1);
 const first=(await bus.read([EventType.UiNativeShellCommandRequested],0,1)).events[0]!;
 await bus.publish({type:first.type,source:first.source,subject:null,data:first.data});await source.request(NativeShellCommandKind.Palette,1);await settle();expect(calls).toBe(1);
 stop();await source.request(NativeShellCommandKind.Palette,2);await settle();expect(calls).toBe(1);
 const missed=(await bus.read([EventType.UiNativeShellCommandRequested],0,64)).events.at(-1)!;
 stop=commands.listen(NativeShellCommandKind.Palette,()=>calls++);await settle();expect(calls).toBe(1);
 await bus.publish({type:missed.type,source:missed.source,subject:null,data:missed.data});await settle();expect(calls).toBe(1);
 await source.request(NativeShellCommandKind.Palette,3);await settle();expect(calls).toBe(2);
 source.stop();await bus.publish({type:first.type,source:first.source,subject:null,data:{...first.data,native_seq:4}});await source.request(NativeShellCommandKind.Palette,5);await settle();expect(calls).toBe(2);stop();
});
