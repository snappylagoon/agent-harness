
export const APP_ORIGINS: readonly string[] = ["http://tauri.localhost", "https://tauri.localhost", "tauri://localhost", "http://localhost:1420"];

export function originAllowed(origin: string | null, host: string | null, corsOrigins: readonly string[]): boolean {
  if (origin === null) {
    return true;
  }
  if (APP_ORIGINS.includes(origin) || corsOrigins.includes(origin)) {
    return true;
  }
  return host !== null && (origin === `http://${host}` || origin === `https://${host}`);
}
