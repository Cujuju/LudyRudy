import { createSignal, For, onCleanup, onMount } from 'solid-js';
import { ProviderIcon } from '@/components/ProviderIcon';
import { providerName } from '@shared/providers';
import { theme, threadColor } from '../theme';
import { createTween, reducedMotion } from './motion';
import { lerp, ThreadCanvas, type Scene } from './ThreadCanvas';

const PROVIDERS = ['drive', 's3', 'dropbox', 'b2', 'onedrive'];
const THREADS_PER_VEIL = 74;
const THREAD_ALPHA = 0.42;
const STRINGING_MS = 2600;
/** Share of the stringing time between the first and last thread starting. */
const STAGGER = 0.6;
/** How far a veil's anchors reach past its own share of the rail, so neighbours overlap. */
const VEIL_OVERLAP = 0.55;
/** 1 crosses every thread at one waist; each veil sits either side of it. */
const TWISTS = [0.8, 1.16, 0.88, 1.2, 0.82];
const POINTER_TWIST = 0.34;
const STACKED_WIDTH = 760;

interface Layout { rail: readonly [number, number]; railY: number; drive: readonly [number, number]; driveY: number }
const WIDE: Layout = { rail: [0.27, 0.98], railY: 0.2, drive: [0.6, 0.9], driveY: 0.8 };
const STACKED: Layout = { rail: [0.06, 0.94], railY: 0.2, drive: [0.2, 0.8], driveY: 0.84 };
const DRIVE = { height: 46, lip: 26, radius: 12, light: 4 };

const layoutFor = (width: number) => (width < STACKED_WIDTH ? STACKED : WIDE);
const railAt = (layout: Layout, veil: number) => lerp(layout.rail[0], layout.rail[1], (veil + 0.5) / PROVIDERS.length);

function drawDrive({ ctx, width, height }: Scene, layout: Layout) {
  const { palette } = theme();
  const left = layout.drive[0] * width - DRIVE.lip;
  const right = layout.drive[1] * width + DRIVE.lip;
  const top = layout.driveY * height;
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
  const face = ctx.createLinearGradient(0, top, 0, top + DRIVE.height);
  face.addColorStop(0, palette.hover);
  face.addColorStop(1, palette.surface);
  ctx.beginPath();
  ctx.roundRect(left, top, right - left, DRIVE.height, DRIVE.radius);
  ctx.fillStyle = face;
  ctx.fill();
  ctx.strokeStyle = palette.borderStrong;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(right - DRIVE.lip, top + DRIVE.height / 2, DRIVE.light, 0, Math.PI * 2);
  ctx.fillStyle = palette.green;
  ctx.fill();
}

/** Five providers strung to one drive. The weave turns as the pointer crosses it. */
export function Installation() {
  let host!: HTMLDivElement;
  const [strung, setStrung] = createSignal(0);
  const [pointer, setPointer] = createSignal(0);
  const [layout, setLayout] = createSignal(WIDE);
  const progress = createTween(strung, STRINGING_MS);
  const turn = createTween(pointer);
  onMount(() => {
    setStrung(1);
    const resize = new ResizeObserver(() => setLayout(layoutFor(host.clientWidth)));
    resize.observe(host);
    onCleanup(() => resize.disconnect());
  });

  function draw(scene: Scene) {
    const { ctx, width, height } = scene;
    const { rail, railY, drive, driveY } = layout();
    const reach = ((rail[1] - rail[0]) / PROVIDERS.length) * (0.5 + VEIL_OVERLAP);
    ctx.globalAlpha = THREAD_ALPHA;
    TWISTS.forEach((twist, veil) => {
      const center = railAt(layout(), veil);
      for (let i = 0; i < THREADS_PER_VEIL; i++) {
        const u = i / (THREADS_PER_VEIL - 1);
        const grown = Math.min(1, Math.max(0, (progress() - u * STAGGER) / (1 - STAGGER)));
        if (!grown) continue;
        const landing = Math.min(1, Math.max(0, lerp(u, 1 - u, twist + turn() * POINTER_TWIST)));
        const fromX = lerp(center - reach, center + reach, u) * width;
        const toX = lerp(drive[0], drive[1], landing) * width;
        ctx.strokeStyle = threadColor((veil + u) / PROVIDERS.length);
        ctx.beginPath();
        ctx.moveTo(fromX, railY * height);
        ctx.lineTo(lerp(fromX, toX, grown), lerp(railY, driveY, grown) * height);
        ctx.stroke();
      }
    });
    drawDrive(scene, layout());
  }

  return (
    <div ref={host} class="installation" onPointerMove={(event) => {
      if (!reducedMotion()) setPointer((event.clientX / window.innerWidth) * 2 - 1);
    }}>
      <ThreadCanvas label="Threads run from five storage providers down into a single drive." draw={draw} />
      <For each={PROVIDERS}>{(id, index) => (
        <span class="anchor" style={{ left: `${railAt(layout(), index()) * 100}%` }}>
          <ProviderIcon type={id} /><span>{providerName(id)}</span>
        </span>
      )}</For>
    </div>
  );
}
