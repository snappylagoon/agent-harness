import { GlobalRegistrator } from "@happy-dom/global-registrator";

// Imported first by `Dom.ts`: a side effect that must run before the testing library (and React DOM) load, because they read `document` at import.
const NATIVE = ["Blob", "File", "FormData", "fetch", "Request", "Response", "Headers", "WebSocket"] as const;
const native = Object.fromEntries(NATIVE.map((name) => [name, (globalThis as Record<string, unknown>)[name]]));
GlobalRegistrator.register({ url: "http://localhost/" });

// happy-dom replaces these with its own classes, and a Blob of its own is "[object Blob]" to Bun's fetch (a native Blob is just as lost on happy-dom's fetch),
// so the body classes, the fetch family and WebSocket (the real-host transport of BusRefreshHost) go together (the media bindings, the SDK upload). One bun process runs every test file, so the replacement leaked into the files that run after the app ones: Bun's stay in force.
// happy-dom keeps using its own inside its elements and its FileReader.
for (const name of NATIVE) {
  Object.defineProperty(globalThis, name, { value: native[name], writable: true, configurable: true });
}
