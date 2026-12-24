import { createSignal } from 'solid-js';
import { Choice } from '../components/Choice';
import { threadColor } from '../theme';
import { createTween, reducedMotion } from './motion';
import { lerp, ThreadCanvas, type Scene } from './ThreadCanvas';

const LIMITS = [
  { value: 'off', label: 'Off' }, { value: '5M', label: '5M' }, { value: '25M', label: '25M' }, { value: '100M', label: '100M' },
] as const;
type Limit = typeof LIMITS[number]['value'];

/** Share of full flow drawn at each limit. */
const FLOW: Record<Limit, number> = { off: 1, '100M': 0.72, '25M': 0.4, '5M': 0.14 };
const THREADS = 84;
const STEP_PX = 10;
const THREAD_ALPHA = 0.55;
const FILES = 16;
const FILE_DOT = 2.4;
/** Ribbon travel in radians per second at full flow. */
const SPEED = 0.55;
const GOLDEN = 0.618;

/** Threads flow as one ribbon; the bandwidth limit narrows and slows it. */
export function Current() {
  const [limit, setLimit] = createSignal<Limit>('off');
  const [playing, setPlaying] = createSignal(true);
  const flow = createTween(() => FLOW[limit()]);
  let phase = 0;
  let last = 0;

  function draw({ ctx, width, height, seconds }: Scene) {
    phase += (seconds - last) * flow() * SPEED;
    last = seconds;
    const swing = height * lerp(0.05, 0.2, flow());
    const girth = height * lerp(0.05, 0.62, flow());
    const yAt = (x: number, thread: number) => {
      const along = x / width;
      const spine = Math.sin(along * 4.2 - phase) * swing + Math.sin(along * 9 - phase * 1.7) * swing * 0.22;
      const twist = Math.cos(along * 5.4 - phase * 0.8 + thread * 0.9);
      return height / 2 + spine + (thread - 0.5) * girth * twist;
    };
    ctx.globalAlpha = THREAD_ALPHA;
    for (let i = 0; i < THREADS; i++) {
      const thread = i / (THREADS - 1);
      ctx.strokeStyle = threadColor(thread);
      ctx.beginPath();
      for (let x = 0; x <= width + STEP_PX; x += STEP_PX) ctx.lineTo(x, yAt(x, thread));
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    for (let i = 0; i < FILES; i++) {
      const thread = (i * GOLDEN) % 1;
      const x = ((phase * 0.24 + i / FILES) % 1) * width;
      ctx.fillStyle = threadColor(thread);
      ctx.beginPath();
      ctx.arc(x, yAt(x, thread), FILE_DOT, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  return (
    <figure class="current">
      <ThreadCanvas label="A ribbon of threads carries files from left to right." draw={draw} playing={playing()} />
      <figcaption>
        <Choice label="Bandwidth limit" options={LIMITS} value={limit()} onChange={setLimit} />
        <button type="button" class="text-button" hidden={reducedMotion()} onClick={() => setPlaying(!playing())}>
          {playing() ? 'Pause motion' : 'Resume motion'}
        </button>
      </figcaption>
    </figure>
  );
}
