import { expect,test } from "bun:test";
import { GLOBAL_WORKSPACE,sessionPath } from "@agent-harness/app/features/navigation/Routes";
test("native fixed fixture Chat setup follows the canonical app route",async()=>{
  const golden=await Bun.file(new URL("../scripts/fixtures/FixtureChatRoute.json",import.meta.url)).json();
  expect(sessionPath(GLOBAL_WORKSPACE,golden.sessionId)).toBe(golden.path);
});
