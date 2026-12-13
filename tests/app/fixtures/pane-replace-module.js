// A pane module that replaces a built-in kind: it shows the context the host gives it (the text, and data attributes for the rest), a button that sets the pane's address
// to `__REPLACE_URL__`, and throws while rendering when the test asks.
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
