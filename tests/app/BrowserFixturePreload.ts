await import("./Dom");
const { setBrowserSettings } = await import("@agent-harness/app/features/browser/BrowserPane");
setBrowserSettings({probe:async()=>false});
export {};
