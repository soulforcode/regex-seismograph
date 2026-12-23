/// <reference lib="webworker" />
import { type Analysis, analyze } from '../core/analyze.ts';
import { buildInput } from '../core/attack.ts';
import { type Program, compile, search } from '../core/matcher.ts';
import { RegexSyntaxError } from '../core/parser.ts';

export type AnalysisRequest =
  | { type: 'analyze'; id: number; source: string; flags: string }
  | { type: 'trace'; id: number; repeats: number };

export type AnalysisResponse =
  | { type: 'analysis'; id: number; analysis: Analysis; trace: Trace; maxRepeats: number }
  | { type: 'error'; id: number; message: string; position: number | null }
  | { type: 'trace'; id: number; trace: Trace };

/** Every character the engine looked at while matching one input, in order. */
export interface Trace {
  repeats: number;
  input: number[];
  positions: Int32Array;
  /** 1 where the character matched, 0 where the engine had to turn back. */
  matched: Uint8Array;
  status: 'match' | 'fail' | 'limit';
}

/** Beyond this many reads a trace is a solid block of ink. */
const MAX_READS = 12_000;
/** Reads in the first trace shown: enough to see the pattern, few enough to follow. */
const COMFORTABLE_READS = 900;
const MAX_REPEATS = 80;

let current: { program: Program; analysis: Analysis } | null = null;

const respond = (response: AnalysisResponse) => postMessage(response);

addEventListener('message', ({ data }: MessageEvent<AnalysisRequest>) => {
  if (data.type === 'trace') {
    if (current) respond({ type: 'trace', id: data.id, trace: trace(data.repeats) });
    return;
  }
  const { id, source, flags } = data;
  current = null;
  try {
    const analysis = analyze(source, flags);
    current = { analysis, program: compile(analysis.regex) };
    const maxRepeats = largestRepeats(MAX_READS);
    const initial = Math.min(maxRepeats, largestRepeats(COMFORTABLE_READS));
    respond({ type: 'analysis', id, analysis, maxRepeats, trace: trace(initial) });
  } catch (error) {
    const position = error instanceof RegexSyntaxError ? error.position : null;
    respond({ type: 'error', id, message: (error as Error).message, position });
  }
});

function trace(repeats: number): Trace {
  const { program, analysis } = current!;
  const input = buildInput(analysis.probe, repeats);
  const positions: number[] = [];
  const matched: number[] = [];
  const { status } = search(program, input, {
    maxSteps: MAX_READS * 20,
    onRead: (position, ok) => {
      positions.push(position);
      matched.push(Number(ok));
    },
  });
  return { repeats, input, positions: Int32Array.from(positions), matched: Uint8Array.from(matched), status };
}

/** The longest input whose trace stays under a number of reads. */
function largestRepeats(maxReads: number): number {
  let repeats = 1;
  while (repeats < MAX_REPEATS) {
    const next = trace(repeats + 1);
    if (next.status === 'limit' || next.positions.length > maxReads) break;
    repeats++;
  }
  return repeats;
}
