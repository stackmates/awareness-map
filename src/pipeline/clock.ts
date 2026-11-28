/** Time comes in through this port (foundation 4). It never reaches an id or a file in the determinism set. */
export interface Clock {
  now(): Date;
}
export const systemClock: Clock = { now: () => new Date() };
export const fixedClock = (iso: string): Clock => ({ now: () => new Date(iso) });
