// How long the suggestions while typing wait after the server fails: little the first time (a request that got lost says
// nothing), longer each time it fails again.
const STEPS_MS = [10_000, 30_000, 2 * 60_000];
const LONG_REST_MS = 5 * 60_000;
/** The month's tokens are used up, or the account may not: trying again soon changes nothing. */
const SETTLED = new Set([401, 403, 429]);

/** `failures`: how many times in a row it has failed, with this one. `status`: of the answer, if there was one. */
export function restAfter(failures: number, status?: number): number {
  return status !== undefined && SETTLED.has(status) ? LONG_REST_MS : STEPS_MS[failures - 1] ?? LONG_REST_MS;
}
