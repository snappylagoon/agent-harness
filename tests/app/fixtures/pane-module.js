// A plugin pane as a module: it shows its saved state and drives api.pane (state, title, close).
const { react: React } = globalThis.__AGENT_HARNESS_UI__;
const h = React.createElement;

export default function Pane(api) {
  return function Body() {
    const [, bump] = React.useState(0);
    const button = (label, act) => h("button", { type: "button", onClick: () => { act(); bump((n) => n + 1); } }, label);
    return h(
      "div",
      { "data-pane-fixture": api.pane.id },
      h("p", { "data-pane-state": "" }, JSON.stringify(api.pane.state.get())),
      button("save", () => api.pane.state.set({ saved: true })),
      button("save big", () => api.pane.state.set("x".repeat(70000))),
      button("close", () => api.pane.close()),
    );
  };
}
