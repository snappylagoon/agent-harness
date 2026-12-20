import { runAcpStub } from "./StubAcp";

await runAcpStub({ name: "agy", defaultText: "antigravity says hi", authMethods: [], harnessArgs: ["acp", "--gemini-dir"] });
