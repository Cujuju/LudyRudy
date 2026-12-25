import { createSignal, For } from 'solid-js';
import { LockKeyhole } from 'lucide-solid';
import { Choice } from '../components/Choice';
import { threadColor } from '../theme';
import { createTween } from './motion';
import { lerp, ThreadCanvas, type Scene } from './ThreadCanvas';

const MODES = [
  { value: 'standard', label: 'Standard' }, { value: 'obfuscate', label: 'Obfuscate' }, { value: 'off', label: 'Off' },
] as const;
type Mode = typeof MODES[number]['value'];

/** Sample names. rclone derives real ones from the vault's password. */
const FILES: ({ plain: string } & Record<Mode, string>)[] = [
  { plain: 'passport.pdf', standard: 'm3l0t8qk5v2hd7ns1e9c', obfuscate: '184.xiaaxwzb.xln', off: 'passport.pdf.bin' },
  { plain: 'taxes.xlsx', standard: 'u9rb4jg6p0ov3afi8k2t', obfuscate: '61.bifma.ftaf', off: 'taxes.xlsx.bin' },
  { plain: 'journal.txt', standard: '2dqh7s5n1mclt0e4gu6r', obfuscate: '97.rwczvit.bfb', off: 'journal.txt.bin' },
  { plain: 'wedding.mov', standard: 'k8vp3ia9f6bj2o0r5hsd', obfuscate: '212.emllqvo.uwd', off: 'wedding.mov.bin' },
  { plain: 'letters.zip', standard: '7tgc1u4e8lnq6m3p9jva', obfuscate: '140.tmbbmza.hqx', off: 'letters.zip.bin' },
];
const SCATTER: Record<Mode, number> = { standard: 1, obfuscate: 0.24, off: 0 };
const STRANDS = 26;
const THREADS = FILES.length * STRANDS;
/** Coprime with THREADS, so each strand lands on its own spot. */
const SHUFFLE_STEP = 47;
const STRAND_SPREAD = 0.62;
const KEYHOLE = 0.16;
const THREAD_ALPHA = 0.6;

/** File names pass through a lock and leave as the vault stores them. */
export function Cipher() {
  const [mode, setMode] = createSignal<Mode>('standard');
  const scatter = createTween(() => SCATTER[mode()]);

  function draw({ ctx, width, height }: Scene) {
    const lane = height / FILES.length;
    const laneY = (thread: number) => {
      const strand = (thread % STRANDS) / (STRANDS - 1) - 0.5;
      return (Math.floor(thread / STRANDS) + 0.5 + strand * STRAND_SPREAD) * lane;
    };
    ctx.globalAlpha = THREAD_ALPHA;
    for (let i = 0; i < THREADS; i++) {
      const from = laneY(i);
      const to = lerp(from, laneY((i * SHUFFLE_STEP) % THREADS), scatter());
      const gate = height / 2 + (i / (THREADS - 1) - 0.5) * KEYHOLE * height;
      ctx.strokeStyle = threadColor(i / (THREADS - 1));
      ctx.beginPath();
      ctx.moveTo(0, from);
      ctx.bezierCurveTo(width * 0.28, from, width * 0.34, gate, width / 2, gate);
      ctx.bezierCurveTo(width * 0.66, gate, width * 0.72, to, width, to);
      ctx.stroke();
    }
  }

  return (
    <figure class="cipher">
      <div class="cipher-wall">
        <ul><For each={FILES}>{(file) => <li>{file.plain}</li>}</For></ul>
        <div class="cipher-threads">
          <ThreadCanvas label="Threads from five file names pass through a lock and scatter." draw={draw} />
          <LockKeyhole size={30} strokeWidth={1.3} aria-hidden="true" />
        </div>
        <ul aria-live="polite"><For each={FILES}>{(file) => <li>{file[mode()]}</li>}</For></ul>
      </div>
      <figcaption>
        <Choice label="Filename encryption" options={MODES} value={mode()} onChange={setMode} />
        <span>Sample names. File contents are encrypted in every mode.</span>
      </figcaption>
    </figure>
  );
}
