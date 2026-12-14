import { z } from "zod";
import { AiAgent, aiAgentResponseOutputText, AiToolAccess, tool } from "@agent-harness/agent";
import { browserToolDescriptions } from "@agent-harness/host/browser/Tools";

// bun examples/LiveHaikuBrowserPlan.ts [model]  (LIVE=1, AWS_PROFILE=apex-dev, AGENT_HARNESS_MODEL_* of pc-aws-sso)
// The tool schemas and descriptions are the real ones; the BROWSER is a fake fixture (fixed result titles), so this proves the
// model's tool-call plan only, not a real page.
const model = process.argv[2] ?? "bedrock-eu:eu.anthropic.claude-haiku-5-5";
const log: string[] = [];
const id = z.string(); const epoch = z.number().int();
const page = { page_id: id, expected_page_epoch: epoch };
const target = { ...page, document_id: id, snapshot_id: id, element_ref: id };
let url = ""; let typed = ""; let state: "blank" | "home" | "results" = "blank"; let snap = 0; let pageEpoch = 1;
const nodes = () => state === "home"
  ? [{ element_ref: "e1", role: "combobox", name: "Search" }, { element_ref: "e2", role: "button", name: "Google Search" }]
  : [{ element_ref: "r1", role: "link", name: "What is an agent harness? - Example Blog" }, { element_ref: "r2", role: "link", name: "Agent harness - Wikipedia (fixture)" }, { element_ref: "r3", role: "link", name: "Building an AI agent harness - Docs (fixture)" }];
const reply = (name: string, body: unknown) => { log.push(`${name} ${JSON.stringify(body).slice(0, 110)}`); return body; };
const t = <S extends z.ZodRawShape>(name: keyof typeof browserToolDescriptions, shape: S, run: (i: z.infer<z.ZodObject<S>>) => unknown) =>
  tool({ name, description: browserToolDescriptions[name], input: z.strictObject(shape), access: AiToolAccess.Read, run: (i) => reply(name, run(i as never)) });
const tools = [
  t("browser_open", { url: z.string() }, (i) => { url = i.url; state = "home"; return { page_id: "p1", outcome: "opened", page_epoch: pageEpoch, document_id: "d1" }; }),
  t("browser_navigate", { ...page, url: z.string() }, (i) => { url = i.url; state = /search\?q=/.test(i.url) ? "results" : "home"; pageEpoch += 1; return { outcome: "opened", page_epoch: pageEpoch, document_id: `d${pageEpoch}` }; }),
  t("browser_snapshot", page, () => { snap += 1; return { outcome: "snapshot", page_epoch: pageEpoch, document_id: `d${pageEpoch}`, snapshot_id: `s${snap}`, nodes: nodes(), truncated: false }; }),
  t("browser_type", { ...target, text: z.string() }, (i) => { typed = i.text; return { outcome: "typed" }; }),
  t("browser_click", target, (i) => { if (i.element_ref === "e2" && typed) { state = "results"; pageEpoch += 1; } return { outcome: "clicked", page_epoch: pageEpoch }; }),
  t("browser_close", page, () => ({ outcome: "closed" })),
];
const agent = new AiAgent("haiku-browser", {
  model,
  instructions: "You drive an in-app browser with the browser_* tools. Be brief.",
  tools: { local: tools },
  settings: { generation: { text: { maxOutputTokens: 1500 } } },
});
const response = await agent.request("Open https://www.google.com, search Google for \"agent harness\", read the results page and report a one-sentence summary plus the first 3 result titles. Close the page at the end.", { caller: { id: "tester@example.com", name: "Tester", kind: "user" } });
console.log(log.join("\n"));
console.log("status:", response.status, "\nanswer:", aiAgentResponseOutputText(response));
console.log("usage:", JSON.stringify((response as unknown as Record<string, unknown>)["usage"] ?? Object.keys(response)));
