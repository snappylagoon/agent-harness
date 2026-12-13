// The origin of the plugin module files. The Rust shell registers the `agh-ui` scheme (src-tauri/src/lib.rs); WebView2 on Windows
// serves a custom scheme as `http://<scheme>.localhost`, the other platforms as `<scheme>://localhost`.

export const UI_SCHEME = "agh-ui";
export const UI_ORIGIN_WINDOWS = "http://agh-ui.localhost";
export const UI_ORIGIN_OTHER = "agh-ui://localhost";

/** The module origin for a user agent string: the http form on Windows, the scheme form elsewhere. */
export function uiOriginFor(userAgent: string): string {
  return /windows/i.test(userAgent) ? UI_ORIGIN_WINDOWS : UI_ORIGIN_OTHER;
}
