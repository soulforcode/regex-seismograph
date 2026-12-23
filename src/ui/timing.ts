import type { Analysis } from '../core/analyze.ts';
import { type Growth, buildInput } from '../core/attack.ts';
import type { TimingRequest } from '../workers/timing.worker.ts';
import { element, svg } from './dom.ts';
import { toText } from './explain.ts';

export interface Sample {
  repeats: number;
  length: number;
  ms: number;
  /** True if the engine was still running when it was stopped, so `ms` is a lower bound. */
  stopped: boolean;
}

const TIMEOUT_MS = 3000;
/** Once a run takes this long, the next one would take too long. */
const ENOUGH_MS = 700;
const MAX_LENGTH = 200_000;

/** Runs the browser's engine on longer and longer inputs until one takes noticeable time. */
export async function* measure(analysis: Analysis, signal: AbortSignal): AsyncGenerator<Sample> {
  const worker = new Worker(new URL('../workers/timing.worker.ts', import.meta.url), { type: 'module' });
  const { source, flagText: flags } = analysis.regex;
  const run = (input: string) => new Promise<number | null>((resolve) => {
    const timer = setTimeout(() => resolve(null), TIMEOUT_MS);
    worker.onmessage = ({ data }: MessageEvent<number>) => {
      clearTimeout(timer);
      resolve(data);
    };
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      resolve(null);
    }, { once: true });
    worker.postMessage({ source, flags, input } satisfies TimingRequest);
  });

  try {
    await run(''); // The first message also pays for starting the thread.
    for (const repeats of schedule(analysis.attack?.growth ?? null)) {
      const input = toText(buildInput(analysis.probe, repeats));
      if (input.length > MAX_LENGTH) return;
      const ms = await run(input);
      if (signal.aborted) return;
      yield { repeats, length: input.length, ms: ms ?? TIMEOUT_MS, stopped: ms === null };
      if (ms === null || ms > ENOUGH_MS) return;
    }
  } finally {
    worker.terminate(); // The only way to interrupt a regex that is stuck.
  }
}

/** Input sizes to try: one more at a time for exponential growth, doubling otherwise. */
function* schedule(growth: Growth | null): Generator<number> {
  if (growth?.kind === 'exponential') {
    const first = Math.max(1, Math.floor(Math.log(20_000) / Math.log(growth.base)));
    for (let repeats = first; ; repeats++) yield repeats;
  }
  for (let repeats = 32; ; repeats *= 2) yield repeats;
}

export function formatDuration(ms: number): string {
  const units: [limit: number, size: number, name: string][] = [
    [1000, 1, 'ms'], [60_000, 1000, 'seconds'], [3_600_000, 60_000, 'minutes'],
    [86_400_000, 3_600_000, 'hours'], [31_557_600_000, 86_400_000, 'days'], [Infinity, 31_557_600_000, 'years'],
  ];
  const [, size, name] = units.find(([limit]) => ms < limit) ?? units.at(-1)!;
  const value = ms / size;
  if (value > 1e6) return `more than a million ${name}`;
  if (value < 0.01) return `under 0.01 ${name}`;
  const digits = value < 10 ? 1 : 0;
  return `${value.toLocaleString('en', { maximumFractionDigits: value < 0.1 ? 2 : digits })} ${name}`;
}

/** Says what the measurements mean, extending exponential growth a little beyond them. */
export function summarize(samples: readonly Sample[], analysis: Analysis): string {
  const last = samples.at(-1);
  if (!last) return '';
  const measured = `${last.length.toLocaleString('en')} characters took ${last.stopped ? 'more than ' : ''}${formatDuration(last.ms)}.`;
  const growth = analysis.attack?.growth;
  if (growth?.kind === 'exponential') {
    const extra = 20;
    const longer = last.length + extra * analysis.probe.pump.length;
    return `${measured} At this rate, ${longer} characters would take about ${formatDuration(last.ms * growth.base ** extra)}.`;
  }
  if (growth?.kind === 'polynomial') {
    return `${measured} At this rate, ${(10 * last.length).toLocaleString('en')} would take about ${formatDuration(last.ms * 10 ** growth.degree)}.`;
  }
  return measured;
}

const VIEW = { maxWidth: 560, height: 230, top: 24, right: 20, bottom: 42, left: 58 };

export function drawTimings(samples: readonly Sample[], availableWidth: number): SVGElement {
  const width = Math.min(VIEW.maxWidth, availableWidth);
  const { height, top, right, bottom, left } = VIEW;
  const maxX = Math.max(...samples.map((sample) => sample.length));
  const minX = Math.min(...samples.map((sample) => sample.length));
  const maxY = niceCeiling(Math.max(1, ...samples.map((sample) => sample.ms)));
  const x = (value: number) => left + ((width - left - right) * (value - minX)) / Math.max(1, maxX - minX);
  const y = (value: number) => height - bottom - ((height - top - bottom) * value) / maxY;

  const chart = svg('svg', { width, height, viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': 'Matching time by input length' });
  for (const share of [0, 0.5, 1]) {
    const at = y(maxY * share);
    chart.append(
      svg('line', { x1: left, x2: width - right, y1: at, y2: at, class: 'grid' }),
      svg('text', { x: left - 8, y: at + 4, class: 'tick end' }, `${(maxY * share).toLocaleString('en')} ms`));
  }
  chart.append(
    svg('text', { x: x(minX), y: height - 22, class: 'tick' }, minX.toLocaleString('en')),
    svg('text', { x: width - right, y: height - 22, class: 'tick end' }, maxX.toLocaleString('en')),
    svg('text', { x: left, y: height - 4, class: 'tick' }, 'Input length in characters'));
  if (samples.length > 1) {
    chart.append(svg('polyline', { points: samples.map((sample) => `${x(sample.length)},${y(sample.ms)}`).join(' '), class: 'line' }));
  }
  for (const sample of samples) {
    const label = `${sample.length.toLocaleString('en')} characters: ${sample.stopped ? 'stopped after ' : ''}${formatDuration(sample.ms)}`;
    chart.append(svg('g', { class: 'point' },
      svg('circle', { cx: x(sample.length), cy: y(sample.ms), r: 4, class: 'dot' }),
      svg('circle', { cx: x(sample.length), cy: y(sample.ms), r: 13, class: 'target' }, svg('title', {}, label))));
  }
  return chart;
}

export function timingTable(samples: readonly Sample[]): HTMLElement {
  const rows = samples.map((sample) => element('tr', {},
    element('td', {}, sample.length.toLocaleString('en')),
    element('td', {}, `${sample.stopped ? 'stopped after ' : ''}${formatDuration(sample.ms)}`)));
  return element('table', {},
    element('thead', {}, element('tr', {}, element('th', {}, 'Characters'), element('th', {}, 'Time'))),
    element('tbody', {}, ...rows));
}

function niceCeiling(value: number): number {
  const power = 10 ** Math.floor(Math.log10(value));
  return [1, 2, 4, 5, 10].map((step) => step * power).find((candidate) => candidate >= value)!;
}
