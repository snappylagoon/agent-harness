import { hostname } from "node:os";

/**
 * A worker id is `<host name>-<pid>` unless the host was given one. On the machine that wrote it, an id of that shape names a process, so the
 * sweep can tell a worker that is gone (its process does not exist) from one that is only quiet. Any other id, another host and a pid that is
 * still alive all answer false: the idle rule of the sweep decides for those.
 */
export function localWorkerGone(self: string, options: { readonly host?: string; readonly alive?: (pid: number) => boolean } = {}): (workerId: string) => boolean {
  const prefix = `${options.host ?? hostname()}-`;
  const alive = options.alive ?? processAlive;
  return (workerId) => {
    if (workerId === self || !workerId.startsWith(prefix)) {
      return false;
    }
    const digits = workerId.slice(prefix.length);
    if (!/^\d+$/.test(digits)) {
      return false;
    }
    return !alive(Number(digits));
  };
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}
