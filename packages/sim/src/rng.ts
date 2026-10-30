/** Small seeded PRNG (mulberry32) so every simulation run is reproducible from its seed. */
export class Rng {
  private s: number;
  constructor(seed: number) {
    this.s = seed >>> 0;
  }
  next(): number {
    this.s = (this.s + 0x6d2b79f5) >>> 0;
    let t = this.s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  int(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1));
  }
  range(min: number, max: number): number {
    return min + this.next() * (max - min);
  }
  chance(p: number): boolean {
    return this.next() < p;
  }
  /** Zipf-like pick over n items (index 0 most popular). */
  zipf(n: number, s = 1.1): number {
    let total = 0;
    for (let i = 1; i <= n; i++) total += 1 / i ** s;
    let r = this.next() * total;
    for (let i = 1; i <= n; i++) {
      r -= 1 / i ** s;
      if (r <= 0) return i - 1;
    }
    return n - 1;
  }
}
