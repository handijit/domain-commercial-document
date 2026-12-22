/** A small seeded generator (mulberry32): the same seed, the same documents. */
const generator = (seed: number) => {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  /** An integer from `min` to `max`, both included. */
  const int = (min: number, max: number): number =>
    min + Math.floor(next() * (max - min + 1));
  return { next, int };
};

type Rng = ReturnType<typeof generator>;

export { generator };
export type { Rng };
