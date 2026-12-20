const { react: React, ui } = globalThis.__AGENT_HARNESS_UI__;

export default function Hello(api) {
  return React.createElement(ui.Button, { onClick: () => api.toast("hi") }, "Hello module");
}
