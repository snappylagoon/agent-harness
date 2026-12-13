import { GlobalRegistrator } from "@happy-dom/global-registrator";

// Imported first by `Dom.ts`: a side effect that must run before the testing library (and React DOM) load, because they read `document` at import.
GlobalRegistrator.register({ url: "http://localhost/" });
