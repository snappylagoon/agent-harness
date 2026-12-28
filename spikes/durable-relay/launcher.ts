// Throwaway: spawned with breakaway; starts the real child then exits, so no live parent pid links to it.
const [hb] = process.argv.slice(2);
const c = Bun.spawn([process.execPath, import.meta.dir + "/child.ts", hb!], { detached: true, stdio: ["ignore", "ignore", "ignore"] });
await Bun.write(hb + ".pid", String(c.pid));
c.unref(); setTimeout(() => process.exit(0), 300);
