/** Offline child Bun processes must not load checkout env files or install imports. */
export function goldenBunCommand(argv: readonly string[], live: boolean): string[] {
  const [command, ...args] = argv;
  if (live || (command !== "bun" && command !== process.execPath)) return [...argv];
  // Normalize only leading runtime flags, never arguments belonging to a script.
  while (args[0] === "--no-env-file" || args[0] === "--no-install") args.shift();
  return [command, "--no-env-file", "--no-install", ...args];
}
