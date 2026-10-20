/**
 * Seeded pseudo-random number generation.
 *
 * Every random choice in SAT Lab (instance generation, WalkSAT's moves) goes
 * through an `Rng` created from a *seed string*, so any instance or run can be
 * reproduced exactly from its seed.
 *
 *  - `cyrb128` hashes the seed string into four 32-bit words.
 *  - `sfc32` (Chris Doty-Humphrey's "Small Fast Counting" generator) turns those
 *    words into a stream of 32-bit outputs. It passes PractRand and BigCrush and
 *    is far better than `Math.random()` for reproducible experiments.
 *  - `int(n)` uses rejection sampling, so integers are exactly uniform rather
 *    than suffering the small modulo bias of `floor(random() * n)`.
 */

export interface Rng {
  /** Next raw 32-bit unsigned integer. */
  u32(): number;
  /** Uniform float in [0, 1) with 32 bits of resolution. */
  next(): number;
  /** Exactly uniform integer in [0, n). Requires 1 <= n <= 2^32. */
  int(n: number): number;
  /** Exactly uniform integer in [lo, hi] (inclusive). */
  range(lo: number, hi: number): number;
  /** Fair coin flip: 0 or 1. */
  bit(): number;
}

/** Hash a string into four 32-bit words (cyrb128 by bryc). */
export function cyrb128(str: string): [number, number, number, number] {
  let h1 = 1779033703,
    h2 = 3144134277,
    h3 = 1013904242,
    h4 = 2773480762;
  for (let i = 0; i < str.length; i++) {
    const k = str.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  h1 ^= h2 ^ h3 ^ h4;
  h2 ^= h1;
  h3 ^= h1;
  h4 ^= h1;
  return [h1 >>> 0, h2 >>> 0, h3 >>> 0, h4 >>> 0];
}

const TWO_32 = 4294967296;

/** Create a generator from a seed string. Same seed ⇒ same stream, on every platform. */
export function createRng(seed: string): Rng {
  let [a, b, c, d] = cyrb128(seed);

  const u32 = (): number => {
    a >>>= 0;
    b >>>= 0;
    c >>>= 0;
    d >>>= 0;
    let t = (a + b) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    d = (d + 1) | 0;
    t = (t + d) | 0;
    c = (c + t) | 0;
    return t >>> 0;
  };

  // Discard the first outputs so that similar seeds diverge immediately.
  for (let i = 0; i < 15; i++) u32();

  const int = (n: number): number => {
    if (!(n >= 1 && n <= TWO_32) || !Number.isInteger(n)) {
      throw new RangeError(`rng.int: n must be an integer in [1, 2^32], got ${n}`);
    }
    // Largest multiple of n that fits in 2^32; reject draws at or above it.
    const limit = TWO_32 - (TWO_32 % n);
    let x = u32();
    while (x >= limit) x = u32();
    return x % n;
  };

  return {
    u32,
    next: () => u32() / TWO_32,
    int,
    range: (lo, hi) => lo + int(hi - lo + 1),
    bit: () => u32() >>> 31,
  };
}
