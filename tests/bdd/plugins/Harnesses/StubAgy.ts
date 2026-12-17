// A stand-in for `agy acp` (modes and arguments: StubAcp.ts). It offers no authMethods: the real `agy` ids are UNCONFIRMED until its
// live gate (tests/live/AntigravityLive.test.ts), and the dialect does not call `authenticate`.
import { runAcpStub } from "./StubAcp";

await runAcpStub({ name: "agy", defaultText: "antigravity says hi", authMethods: [], harnessArgs: ["acp", "--gemini-dir"] });
