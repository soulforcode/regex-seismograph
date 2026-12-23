import './style.css';
import type { Analysis } from './core/analyze.ts';
import { byId, element } from './ui/dom.ts';
import { type Prose, explain, freezingRepeats, toJavaScript, visible } from './ui/explain.ts';
import { drawRailroad } from './ui/railroad.ts';
import { Seismograph } from './ui/seismograph.ts';
import { type Sample, drawTimings, measure, summarize, timingTable } from './ui/timing.ts';
import type { AnalysisRequest, AnalysisResponse, Trace } from './workers/analysis.worker.ts';

const EXAMPLES: { name: string; source: string; flags?: string }[] = [
  { name: 'Words in a loop', source: '^(\\w+\\s?)*$' },
  { name: 'Email check', source: '^([a-zA-Z0-9_.-])+@(([a-zA-Z0-9-])+.)+([a-zA-Z0-9]{2,4})+$' },
  { name: 'Stack Overflow, 2016', source: '^[\\s\\u200c]+|[\\s\\u200c]+$' },
  { name: 'Cloudflare, 2019 (core part)', source: '.*.*=.*' },
  { name: 'Quoted string (safe)', source: '^"(?:[^"\\\\]|\\\\.)*"$' },
];
const TYPING_DELAY_MS = 250;

const patternInput = byId<HTMLInputElement>('pattern');
const flagsInput = byId<HTMLInputElement>('flags');
const errorText = byId('error');
const report = byId('report');
const repeatsInput = byId<HTMLInputElement>('repeats');
const runButton = byId<HTMLButtonElement>('run');
const copyButton = byId<HTMLButtonElement>('copy');
const snippet = byId('snippet');
const seismograph = new Seismograph(byId<HTMLCanvasElement>('trace'), byId('trace-tooltip'));

const worker = new Worker(new URL('./workers/analysis.worker.ts', import.meta.url), { type: 'module' });
const send = (request: AnalysisRequest) => worker.postMessage(request);

/** Identifies the latest request, so that answers to older ones can be ignored. */
let requestId = 0;
let analysis: Analysis | null = null;
let measurement: AbortController | null = null;

function requestAnalysis(): void {
  const source = patternInput.value;
  const flags = flagsInput.value;
  history.replaceState(null, '', `#${new URLSearchParams({ pattern: source, flags })}`);
  report.setAttribute('aria-busy', 'true');
  send({ type: 'analyze', id: ++requestId, source, flags });
}

worker.addEventListener('message', ({ data }: MessageEvent<AnalysisResponse>) => {
  if (data.id !== requestId) return;
  if (data.type === 'trace') return showTrace(data.trace, false);

  report.removeAttribute('aria-busy');
  stopMeasuring();
  if (data.type === 'error') {
    analysis = null;
    report.hidden = true;
    const where = data.position === null ? '' : ` (at character ${data.position + 1})`;
    errorText.textContent = `${data.message}${where}`;
    patternInput.setAttribute('aria-invalid', 'true');
    return;
  }
  errorText.textContent = '';
  patternInput.removeAttribute('aria-invalid');
  report.hidden = false;
  showAnalysis(data.analysis);
  repeatsInput.max = String(data.maxRepeats);
  showTrace(data.trace, true);
});

function showAnalysis(result: Analysis): void {
  analysis = result;
  const { tone, title, summary, cause, fix, notes } = explain(result);
  report.dataset.tone = tone;
  byId('verdict').textContent = title;
  byId('summary').replaceChildren(...prose(summary));

  const { prefix, pump, suffix } = result.probe;
  const parts: HTMLElement[] = [];
  if (prefix.length > 0) parts.push(element('span', {}, visible(prefix)));
  parts.push(element('mark', {}, visible(pump)), element('span', { class: 'times' }, `× ${freezingRepeats(result).toLocaleString('en')}`));
  if (suffix.length > 0) parts.push(element('span', {}, visible(suffix)));
  byId('input-title').textContent = result.attack ? 'Input that triggers it' : 'Input used here';
  byId('input').replaceChildren(...parts);
  snippet.hidden = true;

  byId('cause').replaceChildren(...prose(cause));
  byId('fix').replaceChildren(...(fix ? [element('strong', {}, 'To fix it: '), ...prose(fix)] : []));
  byId('notes').replaceChildren(...notes.map((note) => element('li', {}, ...prose(note))));
  const railroad = byId('railroad');
  railroad.replaceChildren(drawRailroad(result.regex, result.rivals ?? []));
  // A long diagram scrolls sideways; start at the part that matters.
  const hot = railroad.querySelector<SVGGraphicsElement>('.box.hot')?.getBBox();
  railroad.scrollLeft = hot ? hot.x + hot.width / 2 - railroad.clientWidth / 2 : 0;
}

function showTrace(trace: Trace, animate: boolean): void {
  repeatsInput.value = String(trace.repeats);
  byId('repeats-value').textContent = String(trace.repeats);
  const reads = trace.positions.length;
  const { length } = trace.input;
  const perCharacter = reads / Math.max(1, length);
  byId('trace-summary').textContent = `${reads.toLocaleString('en')} reads for an input of ${length} characters, `
    + `${perCharacter.toLocaleString('en', { maximumFractionDigits: 1 })} per character`;
  byId('trace').setAttribute('aria-label', byId('trace-summary').textContent!);
  seismograph.show(trace, animate);
}

async function runMeasurement(): Promise<void> {
  if (!analysis) return;
  stopMeasuring();
  const target = analysis;
  const controller = new AbortController();
  measurement = controller;
  runButton.disabled = true;
  runButton.textContent = 'Running…';
  const samples: Sample[] = [];
  for await (const sample of measure(target, controller.signal)) {
    samples.push(sample);
    const chart = byId('chart');
    chart.replaceChildren(drawTimings(samples, chart.clientWidth));
  }
  if (controller.signal.aborted) return;
  byId('timing-summary').textContent = summarize(samples, target);
  byId('timing-table').replaceChildren(timingTable(samples));
  byId('timing-details').hidden = false;
  resetRunButton('Run again');
}

function stopMeasuring(): void {
  measurement?.abort();
  measurement = null;
  byId('chart').replaceChildren();
  byId('timing-summary').textContent = '';
  byId('timing-details').hidden = true;
  resetRunButton('Run it in this browser');
}

function resetRunButton(label: string): void {
  runButton.disabled = false;
  runButton.textContent = label;
}

function prose(text: Prose): (string | HTMLElement)[] {
  return text.split('`').map((part, i) => (i % 2 === 1 ? element('code', {}, part) : part));
}

function setPattern(source: string, flags: string): void {
  patternInput.value = source;
  flagsInput.value = flags;
  requestAnalysis();
}

function loadFromAddress(): void {
  const parameters = new URLSearchParams(location.hash.slice(1));
  setPattern(parameters.get('pattern') ?? EXAMPLES[0]!.source, parameters.get('flags') ?? '');
}

let typing: ReturnType<typeof setTimeout> | undefined;
for (const input of [patternInput, flagsInput]) {
  input.addEventListener('input', () => {
    clearTimeout(typing);
    typing = setTimeout(requestAnalysis, TYPING_DELAY_MS);
  });
}
repeatsInput.addEventListener('input', () => {
  send({ type: 'trace', id: requestId, repeats: repeatsInput.valueAsNumber });
});
byId('replay').addEventListener('click', () => seismograph.play());
runButton.addEventListener('click', () => void runMeasurement());
copyButton.addEventListener('click', async () => {
  if (!analysis) return;
  const code = toJavaScript(analysis, freezingRepeats(analysis));
  try {
    await navigator.clipboard.writeText(code);
    copyButton.textContent = 'Copied';
    setTimeout(() => (copyButton.textContent = 'Copy as JavaScript'), 1500);
  } catch {
    // Some browsers block the clipboard, so show the code to be copied by hand.
    snippet.textContent = code;
    snippet.hidden = false;
  }
});
byId('examples').append(...EXAMPLES.map(({ name, source, flags = '' }) => {
  const button = element('button', { type: 'button', title: source }, name);
  button.addEventListener('click', () => setPattern(source, flags));
  return button;
}));
addEventListener('hashchange', loadFromAddress);
loadFromAddress();
