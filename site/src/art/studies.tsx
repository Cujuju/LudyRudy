import { For, type JSX } from 'solid-js';
import { threadColor } from '../theme';

const SIZE = 200;
const MIDDLE = SIZE / 2;
const range = (count: number) => Array.from({ length: count }, (_, index) => index);

function Sheet(props: { children: JSX.Element }) {
  return <svg class="study-art" viewBox={`0 0 ${SIZE} ${SIZE}`} aria-hidden="true">{props.children}</svg>;
}

/** Each pin tied to its double, the classic string-art cardioid. */
export function Engine() {
  const pins = 120;
  const radius = 88;
  const pin = (index: number) => {
    const angle = (index / pins) * Math.PI * 2 + Math.PI / 2;
    return [MIDDLE + Math.cos(angle) * radius, MIDDLE + Math.sin(angle) * radius] as const;
  };
  return (
    <Sheet><For each={range(pins)}>{(i) => {
      const [x1, y1] = pin(i);
      const [x2, y2] = pin(i * 2);
      return <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={threadColor(i / pins)} />;
    }}</For></Sheet>
  );
}

/** Four strung corners closing around a keyhole. */
export function Keyhole() {
  const strings = 22;
  const reach = 88;
  const corners = [[1, 1], [1, -1], [-1, -1], [-1, 1]] as const;
  return (
    <Sheet>
      <For each={corners}>{([sx, sy], corner) => <For each={range(strings)}>{(i) => {
        const near = (i / (strings - 1)) * reach;
        return <line x1={MIDDLE + sx * near} y1={MIDDLE} x2={MIDDLE} y2={MIDDLE + sy * (reach - near)}
          stroke={threadColor((corner() + i / strings) / corners.length)} />;
      }}</For>}</For>
      <circle cx={MIDDLE} cy={MIDDLE - 6} r="15" fill="var(--color-background)" />
      <path d={`M${MIDDLE - 6} ${MIDDLE}h12l7 30h-26z`} fill="var(--color-background)" />
    </Sheet>
  );
}

/** Info, warning and error lanes, as the Logs page draws them. */
export function Score() {
  const lanes = [
    { y: 48, color: 'var(--color-accent-light)', count: 46 },
    { y: 100, color: 'var(--color-amber)', count: 13 },
    { y: 152, color: 'var(--color-red)', count: 5 },
  ];
  return (
    <Sheet><For each={lanes}>{(lane) => <>
      <line x1="10" y1={lane.y} x2="190" y2={lane.y} stroke="var(--color-border-strong)" />
      <For each={range(lane.count)}>{(i) => {
        const x = 12 + ((i * 0.618 + lane.count * 0.13) % 1) * 176;
        const reach = 6 + ((i * 7) % 5) * 3.4;
        return <line x1={x} y1={lane.y - reach} x2={x} y2={lane.y + reach} stroke={lane.color} stroke-width="1.4" />;
      }}</For>
    </>}</For></Sheet>
  );
}

/** Rings spreading from the corner where notices land. */
export function Ripple() {
  const rings = 24;
  const corner = 190;
  return (
    <Sheet><For each={range(rings)}>{(i) => {
      const radius = (i + 1) * 7.4;
      return <path d={`M${corner - radius} ${corner}A${radius} ${radius} 0 0 1 ${corner} ${corner - radius}`}
        fill="none" stroke={threadColor(i / (rings - 1))} opacity={1 - (i / rings) * 0.6} />;
    }}</For></Sheet>
  );
}

/** Nightly builds as moon phases; the full one is the stable release. */
export function Moons() {
  const phases = 9;
  const radius = 24;
  return (
    <Sheet><For each={range(phases)}>{(i) => {
      const cx = 38 + (i % 3) * 62;
      const cy = 38 + Math.floor(i / 3) * 62;
      const lit = i / (phases - 1);
      const bulge = Math.abs(1 - 2 * lit) * radius;
      return <>
        <circle cx={cx} cy={cy} r={radius} fill="none" stroke="var(--color-border-strong)" />
        <path d={`M${cx} ${cy - radius}A${radius} ${radius} 0 0 1 ${cx} ${cy + radius}A${bulge} ${radius} 0 0 ${lit > 0.5 ? 1 : 0} ${cx} ${cy - radius}`}
          fill={i === phases - 1 ? 'var(--color-green)' : 'var(--color-accent-light)'} />
      </>;
    }}</For></Sheet>
  );
}

/** A sun going below the horizon: the app at rest in the tray. */
export function Horizon() {
  const lines = 27;
  const radius = 82;
  const horizon = 118;
  return (
    <Sheet><For each={range(lines)}>{(i) => {
      const y = 24 + i * 6;
      const below = y > horizon;
      const half = below ? 90 : Math.sqrt(Math.max(0, radius ** 2 - (y - horizon) ** 2));
      return <line x1={MIDDLE - half} x2={MIDDLE + half} y1={y} y2={y}
        stroke={below ? 'var(--color-border-strong)' : threadColor(1 - i / 16)} stroke-width={below ? 1 : 1.6} />;
    }}</For></Sheet>
  );
}
