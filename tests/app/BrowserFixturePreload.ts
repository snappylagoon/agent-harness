// Match the UI suite's initialization order before installing a synthetic local-port probe.
await import("./Dom");
const { setBrowserSettings } = await import("@agent-harness/app/features/browser/BrowserPane");
setBrowserSettings({probe:async()=>false});
export {};
