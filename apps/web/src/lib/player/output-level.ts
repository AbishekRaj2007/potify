'use client';

/**
 * The volume an <audio> element actually plays at is a product of three independent things:
 *   - the listener's volume (the slider; what the store shows),
 *   - the song's loudness factor (turn loud songs down, from the signed catalog: core `loudnessFactor`),
 *   - a fade (the sleep timer's fade-out, or a crossfade between songs).
 * Each part is set on its own and the element gets the product, so a fade never moves the slider and changing
 * songs never undoes the listener's volume. Volumes are clamped to [0, 1], which is all an element accepts.
 */
export class OutputLevel {
  private user = 1;
  private track = 1;
  private fade = 1;

  constructor(private readonly el: Pick<HTMLMediaElement, 'volume'>) {}

  setUser(v: number): void {
    this.user = clamp(v);
    this.apply();
  }
  setTrack(factor: number): void {
    this.track = clamp(factor);
    this.apply();
  }
  setFade(factor: number): void {
    this.fade = clamp(factor);
    this.apply();
  }
  get value(): number {
    return this.user * this.track * this.fade;
  }

  private apply(): void {
    const v = clamp(this.value);
    // Writing the same value still fires `volumechange` in some browsers; skip no-op writes.
    if (Math.abs(this.el.volume - v) > 1e-4) this.el.volume = v;
  }
}

const clamp = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 1);
