export class HarnessRouteError extends Error {
  constructor(
    readonly harness: string,
    message: string,
  ) {
    super(message);
    this.name = "HarnessRouteError";
  }
}
