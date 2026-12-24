import { createEffect, createSignal, onCleanup, onMount, untrack } from 'solid-js';
import { theme } from '../theme';
import { reducedMotion } from './motion';

export interface Scene {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  /** Seconds of playback so far; stands still unless `playing`. */
  seconds: number;
}

const MAX_PIXEL_RATIO = 2;
/** A tab returning from the background resumes instead of leaping ahead. */
const MAX_FRAME_SECONDS = 0.05;
export const THREAD_WIDTH = 0.9;

export const lerp = (from: number, to: number, t: number) => from + (to - from) * t;

/** Repaints when a signal read by `draw` changes, and every frame while `playing` and on screen. */
export function ThreadCanvas(props: { label: string; draw: (scene: Scene) => void; playing?: boolean }) {
  let canvas!: HTMLCanvasElement;
  let seconds = 0;
  const [size, setSize] = createSignal({ width: 0, height: 0 });
  const [visible, setVisible] = createSignal(false);

  function paint() {
    const { width, height } = size();
    const ctx = canvas.getContext('2d');
    if (!ctx || !width || !height) return;
    const ratio = Math.min(MAX_PIXEL_RATIO, window.devicePixelRatio);
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    ctx.scale(ratio, ratio);
    ctx.lineWidth = THREAD_WIDTH;
    ctx.globalCompositeOperation = theme().scheme === 'dark' ? 'screen' : 'multiply';
    props.draw({ ctx, width, height, seconds });
  }

  onMount(() => {
    const resize = new ResizeObserver(([entry]) => {
      if (entry) setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    const presence = new IntersectionObserver(([entry]) => setVisible(!!entry?.isIntersecting));
    resize.observe(canvas);
    presence.observe(canvas);
    onCleanup(() => { resize.disconnect(); presence.disconnect(); });
  });
  createEffect(() => { if (visible()) paint(); });
  createEffect(() => {
    if (!props.playing || !visible() || reducedMotion()) return;
    let last = performance.now();
    const step = (now: number) => {
      seconds += Math.min(MAX_FRAME_SECONDS, Math.max(0, now - last) / 1000);
      last = now;
      untrack(paint);
      frame = requestAnimationFrame(step);
    };
    let frame = requestAnimationFrame(step);
    onCleanup(() => cancelAnimationFrame(frame));
  });

  return <canvas ref={canvas} class="threads" role="img" aria-label={props.label} />;
}
