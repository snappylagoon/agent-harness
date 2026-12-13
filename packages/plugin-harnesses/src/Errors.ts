/** The harness asked for is not mounted (never was, or its plugin was unmounted), or is mounted but cannot run. */
export class HarnessRouteError extends Error {
  constructor(
    readonly harness: string,
    message: string,
  ) {
    super(message);
    this.name = "HarnessRouteError";
  }
}
