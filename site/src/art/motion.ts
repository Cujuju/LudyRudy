import { createEffect, createSignal, onCleanup, untrack } from 'solid-js';

const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
const [reducedMotion, setReducedMotion] = createSignal(motionQuery.matches);
motionQuery.addEventListener('change', (event) => setReducedMotion(event.matches));
export { reducedMotion };

const RESTRING_MS = 900;
const ease = (t: number) => 1 - (1 - t) ** 3;

/** Follows `target` smoothly; jumps when the visitor prefers reduced motion. */
export function createTween(target: () => number, duration = RESTRING_MS, start = untrack(target)): () => number {
  const [value, setValue] = createSignal(start);
  createEffect(() => {
    const to = target();
    const from = untrack(value);
    if (reducedMotion()) {
      setValue(to);
      return;
    }
    if (from === to) return;
    const began = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, Math.max(0, now - began) / duration);
      setValue(from + (to - from) * ease(t));
      if (t < 1) frame = requestAnimationFrame(step);
    };
    let frame = requestAnimationFrame(step);
    onCleanup(() => cancelAnimationFrame(frame));
  });
  return value;
}
