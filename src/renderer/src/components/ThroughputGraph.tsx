import { createMemo, createSignal, createUniqueId, onCleanup, Show } from 'solid-js';
import { Activity } from 'lucide-solid';
import { formatBytes, formatSpeed } from '../lib/format';
import { HISTORY_MS, SAMPLE_MS, sampleTime, visibleSamples } from '../lib/speedHistory';
import type { AppStore } from '../store';

const CHART_WIDTH = 600;

export function ThroughputGraph(props: { store: AppStore; showLimit?: boolean }) {
  const gradient = createUniqueId();
  const stats = () => props.store.snapshot()?.stats;
  const [now, setNow] = createSignal(sampleTime(Date.now()));
  const clock = window.setInterval(() => setNow(sampleTime(Date.now())), SAMPLE_MS);
  onCleanup(() => window.clearInterval(clock));
  const plot = createMemo(() => {
    const history = props.store.speeds();
    const end = Math.max(now(), history.at(-1)?.time ?? 0);
    const samples = visibleSamples(history, end);
    const last = samples.at(-1);
    if (!last) return;
    const peak = Math.max(1, ...samples.map(({ speed }) => speed));
    const y = (speed: number) => 96 - speed / peak * 88;
    const x = (time: number) => CHART_WIDTH * (1 - (end - time) / HISTORY_MS);
    const points = samples.map(({ time, speed }) => `${x(time)},${y(speed)}`).join(' ');
    return { points, start: x(samples[0]!.time), right: x(last.time), end: y(last.speed) };
  });
  return (
    <section class="panel throughput">
      <div class="row secondary"><Activity size={16} />Transfer speed<Show when={props.showLimit}><span>· Cap {stats()?.bwLimit ?? 'off'}</span></Show></div>
      <strong>{formatSpeed(stats()?.speed ?? null)}</strong>
      <span class="secondary">{formatBytes(stats()?.bytes ?? null)} transferred</span>
      <div class="speed-chart">
        <svg viewBox={`0 0 ${CHART_WIDTH} 100`} preserveAspectRatio="none" aria-hidden="true">
          <defs><linearGradient id={gradient} x2="0" y2="1">
            <stop stop-color="currentColor" stop-opacity=".42" /><stop offset="1" stop-color="currentColor" stop-opacity="0" />
          </linearGradient></defs>
          <path d={`M0 10H${CHART_WIDTH} M0 52H${CHART_WIDTH} M0 96H${CHART_WIDTH}`} stroke="var(--color-border-strong)" stroke-dasharray="4 6" />
          <Show when={plot()}>{(line) => <>
            <polygon points={`${line().start},100 ${line().points} ${line().right},100`} fill={`url(#${gradient})`} />
            <polyline points={line().points} fill="none" stroke="currentColor" stroke-width="2" vector-effect="non-scaling-stroke" />
          </>}</Show>
        </svg>
        <Show when={plot()}>{(line) => <i style={{ top: `${line().end}%`, right: `${100 * (1 - line().right / CHART_WIDTH)}%` }} />}</Show>
      </div>
      <small class="secondary">Last 60 seconds</small>
    </section>
  );
}
