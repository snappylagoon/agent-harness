/** Capture before Dom registers happy-dom: Bun.serve requires Bun's Response and request classes. */
export const nativeApiGlobals = { fetch: globalThis.fetch, Request: globalThis.Request, Response: globalThis.Response, Headers: globalThis.Headers, AbortController: globalThis.AbortController, AbortSignal: globalThis.AbortSignal };
