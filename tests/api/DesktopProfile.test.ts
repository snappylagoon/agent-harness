import { expect,test } from "bun:test";
import { resolve,join } from "node:path";
import { desktopArguments,desktopRows } from "@agent-harness/api/DesktopProfile";

test("desktop profile preserves data independently of native cwd and selects real catalogue",()=>{
  const data=resolve("work/profile-data"),resources=resolve("work/profile-resources");
  const rows=desktopRows(data,resources);
  const options=(id:string)=>rows.find(row=>row.id===id)!.options as Record<string,unknown>;
  expect(options("storage").url).toBe(`libsql:${join(data,"agent.db").replaceAll("\\","/")}`);
  expect(options("models")).toMatchObject({labs:join(resources,"model_labs.yaml"),providers:join(resources,"model_providers.yaml"),user:join(data,"models.user.yaml")});
  expect(options("mcp").stateDir).toBe(join(data,"mcp"));
  for (const id of ["claude", "codex", "grok", "antigravity"]) expect(options(id).stateDir).toBe(join(data, "harness-sessions"));
  expect(rows.some(row=>row.module==="@agent-harness/plugin-providers/Fake")).toBe(false);
});
test.each([[],["--data","relative"],["--data",resolve("data"),"--plugins","foreign"],["--browser-acceptance-mode","model"]].map(argv=>({argv})))("normal engine refuses foreign arguments %j",({argv})=>{
  expect(()=>desktopArguments(argv,resolve("resources"))).toThrow("desktop_arguments_refused");
});
test("normal engine internally chooses exact loopback origin and private directories",()=>{
  const data=resolve("work/data"),resources=resolve("work/resources"),input=desktopArguments(["--data",data],resources);
  expect(input.args).toEqual(["--data",data,"--host","127.0.0.1","--port","0","--cors-origin","http://tauri.localhost","--cors-origin","http://localhost:1420","--system-prompt",join(resources,"system_prompt.md"),"--system-prompt-dir",data,...["workspaces","projects","commands","prompts"].flatMap(name=>[`--${name}`,join(data,name)])]);
});
test("normal profile mounts one existing env-only resolver and redactor without an environment map",()=>{
  const rows=desktopRows(resolve("work/profile-data"),resolve("work/profile-resources")).filter(row=>row.module==="@agent-harness/plugin-secrets");
  expect(rows).toEqual([{id:"managed-normal-secrets",module:"@agent-harness/plugin-secrets",options:{providers:["env"]}}]);
});
test("normal profile has no file store row: the engine mounts it, and a second one stops the host",()=>{
  const rows=desktopRows(resolve("work/profile-data"),resolve("work/profile-resources"));
  expect(rows.some(row=>row.module==="@agent-harness/plugin-seams/Files")).toBe(false);
  expect(desktopArguments(["--data",resolve("work/profile-data")],resolve("work/r")).args).not.toContain("--files");
});
