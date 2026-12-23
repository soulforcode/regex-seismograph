import type { Ambiguity } from './ambiguity.ts';
import type { Alphabet } from './alphabet.ts';
import { type Program, search } from './matcher.ts';

/** An input of adjustable length: the prefix, the pump repeated n times, then the suffix. */
export interface Probe {
  prefix: number[];
  pump: number[];
  suffix: number[];
}

export type Growth =
  | { kind: 'exponential'; /** Steps multiply by this per repetition. */ base: number }
  | { kind: 'polynomial'; /** Steps grow like n to this power. */ degree: number };

export interface Attack {
  probe: Probe;
  growth: Growth;
  ambiguity: Ambiguity;
}

/**
 * Step budgets. A real exponential attack exhausts its budget within some twenty repetitions.
 * Polynomial candidates are screened cheaply, and only the steepest are measured properly.
 */
const EXPONENTIAL_BUDGET = 300_000;
const MAX_EXPONENTIAL_REPEATS = 40;
const SCREEN_BUDGET = 30_000;
const CONFIRM_BUDGET = 2_000_000;
const MAX_CONFIRMATIONS = 4;
/** A long tail of breaking characters defeats patterns that tolerate a few stray ones. */
const LONG_SUFFIX = 12;
const MAX_BREAKERS = 24;

interface Candidate {
  ambiguity: Ambiguity;
  probe: Probe;
  slope: number;
}

export function buildInput({ prefix, pump, suffix }: Probe, repeats: number): number[] {
  const input = [...prefix];
  for (let i = 0; i < repeats; i++) input.push(...pump);
  input.push(...suffix);
  return input;
}

/**
 * Turns an ambiguity into an input that is demonstrably slow.
 *
 * Ambiguity alone is harmless: `/a+/` is ambiguous about where to start, but succeeds at once.
 * The engine only explores every route if the match fails afterwards, so this tries endings
 * until the measured step count grows the way the theory predicts.
 */
export function findAttack(program: Program, ambiguities: Ambiguity[], alphabet: Alphabet): Attack | null {
  const candidates = ambiguities.map((ambiguity) => ({
    ambiguity,
    probes: variants(program, ambiguity, alphabet),
  }));

  for (const { ambiguity, probes } of candidates) {
    if (ambiguity.growth !== 'exponential') continue;
    for (const probe of probes) {
      const base = measureBase(program, probe);
      if (base !== null) return { probe, ambiguity, growth: { kind: 'exponential', base } };
    }
  }

  // This also runs for exponential findings: a counter that was approximated as endless, as in
  // (a|a){1,30}, can turn out to grow more slowly.
  const screened: Candidate[] = [];
  for (const { ambiguity, probes } of candidates) {
    for (const probe of probes) {
      const slope = measureSlope(program, probe, SCREEN_BUDGET);
      if (slope < 1.4) continue;
      screened.push({ ambiguity, probe, slope });
      break;
    }
  }
  const confirmed = screened
    .toSorted((a, b) => b.slope - a.slope)
    .slice(0, MAX_CONFIRMATIONS)
    .map((candidate) => ({ ...candidate, slope: measureSlope(program, candidate.probe, CONFIRM_BUDGET) }))
    .filter(({ slope }) => slope >= 1.6);
  // Measured slopes are noisy. Among those near the top, take the one that ranked first,
  // because it is the easiest to explain.
  const top = Math.max(...confirmed.map(({ slope }) => slope));
  const steepest = confirmed
    .filter(({ slope }) => slope > top - 0.3)
    .sort((a, b) => ambiguities.indexOf(a.ambiguity) - ambiguities.indexOf(b.ambiguity))[0];
  if (!steepest) return null;
  const { ambiguity, probe, slope } = steepest;
  return { ambiguity, probe, growth: { kind: 'polynomial', degree: Math.max(2, Math.round(slope)) } };
}

/** Every combination of beginning and ending worth trying around a pump, simplest first. */
function variants(program: Program, ambiguity: Ambiguity, alphabet: Alphabet): Probe[] {
  const breakers = alphabet.breakers().slice(0, MAX_BREAKERS);
  const suffixes = [
    ...breakers.map((char) => [char]),
    [],
    ...breakers.map((char) => Array<number>(LONG_SUFFIX).fill(char)),
  ];
  const readable = spell(ambiguity, (mask) => alphabet.pick(mask));
  const rare = spell(ambiguity, (mask) => alphabet.pickRare(mask));
  const spellings = String(readable.pump) === String(rare.pump) ? [readable] : [readable, rare];
  const probes = spellings.flatMap((words) => suffixes.map((suffix) => ({ ...words, suffix })));
  if (program.anchored) return probes;
  // In /^\s+|\s+$/ the first branch swallows leading spaces and matches, which hides the slow
  // second branch. An unanchored search can be moved off the start by one stray character.
  const shifted = breakers.flatMap((lead) =>
    breakers.map((char) => ({ prefix: [lead, ...readable.prefix], pump: readable.pump, suffix: [char] })));
  return [...probes, ...shifted.slice(0, MAX_BREAKERS)];
}

/** Settles on concrete characters for an ambiguity. */
export function spell({ prefix, pump }: Ambiguity, pick: (mask: bigint) => number) {
  return { prefix: prefix.map(pick), pump: pump.map(pick) };
}

const stepsFor = (program: Program, probe: Probe, repeats: number, maxSteps: number) => {
  const result = search(program, buildInput(probe, repeats), { maxSteps });
  return result.status === 'limit' ? null : result.steps;
};

/** The factor by which each repetition multiplies the work, or null if growth is slower. */
function measureBase(program: Program, probe: Probe): number | null {
  const history: number[] = [];
  for (let repeats = 1; repeats <= MAX_EXPONENTIAL_REPEATS; repeats++) {
    const steps = stepsFor(program, probe, repeats, EXPONENTIAL_BUDGET);
    if (steps === null) {
      if (history.length < 3) return null;
      const base = Math.sqrt(history.at(-1)! / history.at(-3)!);
      // Polynomials also reach the budget, but by then their ratio is close to 1.
      return base >= 1.6 ? base : null;
    }
    history.push(steps);
  }
  return null;
}

/** The exponent d in steps ~ n^d, read off the last doubling of n that fits the budget. */
function measureSlope(program: Program, probe: Probe, budget: number): number {
  let slope = 0;
  let previous = stepsFor(program, probe, 2, budget);
  for (let repeats = 4; previous !== null && repeats <= 1024; repeats *= 2) {
    const steps = stepsFor(program, probe, repeats, budget);
    if (steps === null) break;
    slope = Math.log2(steps / previous);
    previous = steps;
  }
  return slope;
}
