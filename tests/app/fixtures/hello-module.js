// A module as the build produces it: it reads React and the components from the host object, never from its own copy.
const { react: React, ui } = globalThis.__AGENT_HARNESS_UI__;

export default function Hello(api) {
  return React.createElement(ui.Button, { onClick: () => api.toast("hi") }, "Hello module");
}
