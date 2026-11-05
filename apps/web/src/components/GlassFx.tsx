'use client';
import { useEffect } from 'react';

const GLASS = '.glass, .glass-strong, .glass-thin';

/**
 * The "water" on the glass. It only sets a few CSS variables; all drawing is CSS (see `.glass::before` in globals.css):
 *  - a soft light that follows the pointer across the glass (--mx / --my), like a finger's reflection on a wet surface;
 *  - a ripple that spreads from the point where the pointer enters or presses (class `glass-rippling`).
 * Ripples are skipped for people who ask for reduced motion; the following light stays (it does not animate by itself).
 */
export function GlassFx() {
  useEffect(() => {
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
    let frame = 0;
    let last: { el: HTMLElement; x: number; y: number } | null = null;

    const place = (el: HTMLElement, x: number, y: number) => {
      const r = el.getBoundingClientRect();
      el.style.setProperty('--mx', `${x - r.left}px`);
      el.style.setProperty('--my', `${y - r.top}px`);
    };
    const ripple = (el: HTMLElement) => {
      if (reduce.matches) return;
      el.classList.remove('glass-rippling');
      void el.offsetWidth; // restart the animation even if one is still running
      el.classList.add('glass-rippling');
      const done = () => el.classList.remove('glass-rippling');
      el.addEventListener('animationend', done, { once: true });
    };
    const target = (e: Event) =>
      e.target instanceof Element ? e.target.closest<HTMLElement>(GLASS) : null;

    const onMove = (e: PointerEvent) => {
      const el = target(e);
      if (!el) return;
      last = { el, x: e.clientX, y: e.clientY };
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0;
          if (last) place(last.el, last.x, last.y);
        });
    };
    const onOver = (e: PointerEvent) => {
      const el = target(e);
      if (!el || (e.relatedTarget instanceof Node && el.contains(e.relatedTarget))) return; // moving inside it
      place(el, e.clientX, e.clientY);
      ripple(el);
    };
    const onDown = (e: PointerEvent) => {
      const el = target(e);
      if (!el) return;
      place(el, e.clientX, e.clientY);
      ripple(el);
    };

    document.addEventListener('pointermove', onMove, { passive: true });
    document.addEventListener('pointerover', onOver, { passive: true });
    document.addEventListener('pointerdown', onDown, { passive: true });
    return () => {
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerover', onOver);
      document.removeEventListener('pointerdown', onDown);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);
  return null;
}
