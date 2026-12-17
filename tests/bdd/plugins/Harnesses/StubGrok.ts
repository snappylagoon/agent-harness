// A stand-in for `grok agent stdio` (modes and arguments: StubAcp.ts). authMethods offers `cached_token`, which is UNCONFIRMED for
// the real grok until its live gate (tests/live/GrokLive.test.ts).
import { runAcpStub } from "./StubAcp";

await runAcpStub({ name: "grok", defaultText: "grok says hi", authMethods: ["cached_token"], harnessArgs: ["agent", "stdio"] });
