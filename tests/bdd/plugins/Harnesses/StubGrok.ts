import { runAcpStub } from "./StubAcp";

await runAcpStub({ name: "grok", defaultText: "grok says hi", authMethods: ["cached_token"], harnessArgs: ["agent", "stdio"] });
