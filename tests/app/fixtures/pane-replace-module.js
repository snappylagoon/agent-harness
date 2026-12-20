const { react: React } = globalThis.__AGENT_HARNESS_UI__;
const h = React.createElement;

export default function Pane(api) {
  return function Body() {
    if (globalThis.__REPLACE_CRASH__ === true) {
      throw new Error("replacement crashed");
    }
    const pane = api.pane;
    return h(
      "div",
      { "data-replace-fixture": pane.kind, "data-replace-terminal": pane.terminalId ?? "", "data-replace-items": api.chat.items.map((one) => `${one.kind}:${one.text}`).join("|") },
      h("button", { type: "button", "data-replace-seturl": "", onClick: () => pane.setUrl(globalThis.__REPLACE_URL__) }, "go"),
      `Replaced ${pane.kind} | session=${pane.sessionId ?? ""} | url=${pane.url ?? ""} | id=${pane.id}`,
    );
  };
}
