import { ApiError } from "./serverClient";

/** Says whether the server is lost, by how each look at it went. A server that is only slow once is not. */
export class Pulse {
  private failures = 0;

  /** `error`: what went wrong this time, or undefined if it answered. */
  lost(error: unknown): boolean {
    this.failures = error === undefined ? 0 : this.failures + 1;
    return this.failures > 1 || (error instanceof ApiError && error.status === 0); // 0: nobody is there
  }

  reset(): void {
    this.failures = 0;
  }
}
