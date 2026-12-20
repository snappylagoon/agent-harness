
export const UI_SCHEME = "agh-ui";
export const UI_ORIGIN_WINDOWS = "http://agh-ui.localhost";
export const UI_ORIGIN_OTHER = "agh-ui://localhost";

export function uiOriginFor(userAgent: string): string {
  return /windows/i.test(userAgent) ? UI_ORIGIN_WINDOWS : UI_ORIGIN_OTHER;
}
