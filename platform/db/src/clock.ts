/** Time source. Injected everywhere so tests control time and SQL never depends on the database clock. */
export interface Clock {
  now(): Date;
}
export const systemClock: Clock = { now: () => new Date() };
