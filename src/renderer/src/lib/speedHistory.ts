export interface SpeedSample { time: number; speed: number }
export const SAMPLE_MS = 1000;
export const HISTORY_MS = 60 * SAMPLE_MS;
export const sampleTime = (time: number) => Math.floor(time / SAMPLE_MS) * SAMPLE_MS;

export function visibleSamples(history: SpeedSample[], now: number) {
  return history.filter(({ time }) => time >= now - HISTORY_MS && time <= now);
}

export function recordSpeed(history: SpeedSample[], time: number, speed: number): SpeedSample[] {
  const bucket = sampleTime(time);
  const recent = visibleSamples(history, bucket).filter((sample) => sample.time !== bucket);
  return [...recent, { time: bucket, speed }];
}
