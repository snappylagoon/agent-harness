/** Only a separately verified owned launch may be closed by automatic cleanup. */
export async function cleanupComposer(owned: boolean, cleanup: { quit(): Promise<void>; stopObserver(): void }): Promise<void> {
  try { if (owned) await cleanup.quit(); }
  finally { cleanup.stopObserver(); }
}
