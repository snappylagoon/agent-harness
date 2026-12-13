// A composer replacement as a module: it reads api.composer on every render (the host keeps it current).
const { react: React } = globalThis.__AGENT_HARNESS_UI__;
const h = React.createElement;

export default function Composer(api) {
  return function Box() {
    const c = api.composer;
    return h(
      "div",
      null,
      h("textarea", { "aria-label": "box", value: c.draft, onChange: (event) => c.setDraft(event.target.value) }),
      h("button", { onClick: () => c.send(c.draft) }, "Send it"),
      h("button", { onClick: () => c.stop() }, "Stop it"),
      h("p", null, c.busy ? "busy" : "idle"),
      h("p", { "data-members": "" }, Object.keys(c).sort().join(",")),
    );
  };
}
