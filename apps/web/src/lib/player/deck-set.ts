'use client';
import type { Deck } from './crossfade-controller';
import { OutputLevel } from './output-level';
import { SourceSwitcher } from './source-switch';

/** One <audio> element with its volume mixer and its mirror fallover (see output-level.ts, source-switch.ts). */
export interface PlayerDeck extends Deck {
  sources: SourceSwitcher;
}

/**
 * The player's <audio> elements ("decks"). One is ACTIVE: it is the player, and only its events count. The other
 * one is idle, or busy with a song the listener does not control: the next song loading early (preroll.ts) or the
 * last one fading out (crossfade-controller.ts). `data-active` marks the active element for tests and devtools.
 */
export class DeckSet {
  readonly all: readonly PlayerDeck[];
  private readonly first: PlayerDeck;
  private idx = 0;

  constructor(elements: readonly HTMLAudioElement[]) {
    this.all = elements.slice(0, 2).map((el) => {
      el.preload = 'auto';
      return { el, level: new OutputLevel(el), sources: new SourceSwitcher(el) };
    });
    const first = this.all[0];
    if (!first) throw new Error('The player needs an <audio> element');
    this.first = first;
    this.mark();
  }

  get active(): PlayerDeck {
    return this.all[this.idx] ?? this.first;
  }

  /** The other deck, or null when the page gave only one element (no crossfade or preroll then). */
  get idle(): PlayerDeck | null {
    return this.all.length < 2 ? null : (this.all[1 - this.idx] ?? null);
  }

  /** Make `deck` the player. */
  activate(deck: PlayerDeck): void {
    const i = this.all.indexOf(deck);
    if (i < 0 || i === this.idx) return;
    this.idx = i;
    this.mark();
  }

  /** Run `fn` on `ev` from whichever element is active when it fires; the other deck's events are ignored. */
  onActive<K extends keyof HTMLMediaElementEventMap>(
    ev: K,
    fn: () => void,
    signal: AbortSignal,
  ): void {
    for (const { el } of this.all)
      el.addEventListener(
        ev,
        () => {
          if (el === this.active.el) fn();
        },
        { signal },
      );
  }

  private mark(): void {
    this.all.forEach((d, i) => d.el.toggleAttribute('data-active', i === this.idx));
  }
}

/** Stop an element and drop its source, so it holds no song. */
export function unload(el: HTMLAudioElement): void {
  el.pause();
  el.removeAttribute('src');
  el.load();
}
