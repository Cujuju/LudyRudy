import { createSignal } from 'solid-js';
import { Choice } from '../components/Choice';
import { theme, threadColor } from '../theme';
import { createTween } from './motion';
import { ThreadCanvas, type Scene } from './ThreadCanvas';

const MODES = [{ value: 'copy', label: 'Copy' }, { value: 'sync', label: 'Sync' }] as const;
const RUNS = [{ value: 'dry', label: 'Dry run' }, { value: 'live', label: 'Run now' }] as const;
type Mode = typeof MODES[number]['value'];
type Run = typeof RUNS[number]['value'];

const RESULT: Record<Run, Record<Mode, string>> = {
  live: {
    copy: 'Source files are copied. Files found only at the destination stay.',
    sync: 'The destination now matches the source. Files found only there are removed.',
  },
  dry: {
    copy: 'Nothing changes. rclone reports what it would copy.',
    sync: 'Nothing changes. rclone reports what it would copy and remove.',
  },
};

const PINS = 96;
/** Angle between a pin and its partner; opens the waist between the rings. */
const TWIST = (Math.PI * 2) / 3;
const EXTRAS = 22;
const EXTRA_RING = 1.2;
const PIN_DOT = 1.7;
const EXTRA_DOT = 3.6;
const DASH = [2, 7];
const THREAD_ALPHA = 0.6;

/** Two rings of files, source and destination. Copy keeps the outer ring; sync clears it. */
export function Correspondence() {
  const [mode, setMode] = createSignal<Mode>('copy');
  const [run, setRun] = createSignal<Run>('live');
  const kept = createTween(() => (mode() === 'sync' && run() === 'live' ? 0 : 1));

  function draw({ ctx, width, height }: Scene) {
    const radius = Math.min(height * 0.38, width * 0.17);
    const sourceX = radius * EXTRA_RING + EXTRA_DOT;
    const targetX = width - sourceX;
    const middle = height / 2;
    const dot = (x: number, y: number, size: number) => { ctx.beginPath(); ctx.arc(x, y, size, 0, Math.PI * 2); };
    ctx.globalAlpha = THREAD_ALPHA;
    ctx.setLineDash(run() === 'dry' ? DASH : []);
    for (let i = 0; i < PINS; i++) {
      const angle = (i / PINS) * Math.PI * 2;
      const from = [sourceX + Math.cos(angle) * radius, middle + Math.sin(angle) * radius] as const;
      const to = [targetX + Math.cos(angle + TWIST) * radius, middle + Math.sin(angle + TWIST) * radius] as const;
      // Mirrored, so the spectrum closes without a seam.
      ctx.strokeStyle = ctx.fillStyle = threadColor(Math.abs((i / PINS) * 2 - 1));
      ctx.beginPath();
      ctx.moveTo(...from);
      ctx.lineTo(...to);
      ctx.stroke();
      dot(...from, PIN_DOT);
      ctx.fill();
      dot(...to, PIN_DOT);
      ctx.fill();
    }
    ctx.setLineDash([]);
    const doomed = mode() === 'sync';
    ctx.globalAlpha = kept();
    ctx.strokeStyle = ctx.fillStyle = doomed ? theme().palette.red : theme().palette.amber;
    for (let i = 0; i < EXTRAS; i++) {
      const angle = (i / EXTRAS) * Math.PI * 2;
      const reach = radius * (EXTRA_RING + (1 - kept()) * 0.5);
      dot(targetX + Math.cos(angle) * reach, middle + Math.sin(angle) * reach, EXTRA_DOT);
      if (doomed) ctx.stroke();
      else ctx.fill();
    }
  }

  return (
    <figure class="correspondence">
      <ThreadCanvas label="Threads tie each file in a source ring to its match in a destination ring." draw={draw} />
      <div class="ends"><span>Source</span><span>Destination</span></div>
      <figcaption>
        <Choice label="Job type" options={MODES} value={mode()} onChange={setMode} />
        <Choice label="Run" options={RUNS} value={run()} onChange={setRun} />
        <span aria-live="polite">{RESULT[run()][mode()]}</span>
      </figcaption>
    </figure>
  );
}
