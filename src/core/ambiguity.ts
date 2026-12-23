import { type Automaton, START } from './automaton.ts';
import { Budget, components, reachable, shortestPath } from './graph.ts';

/** A string whose characters are still open: any member of each mask will do. */
export type Word = bigint[];

/**
 * A backtracking engine is slow when one string can be read along many routes and all of them
 * end in failure. How the number of routes grows with the string is decided by the shape of
 * the automaton (Weber & Seidl, 1991):
 *
 * - exponentially, if some state can return to itself in two different ways over one string;
 * - polynomially, if there are states p and q and one string that leads from p back to p,
 *   from p to q, and from q back to q;
 * - otherwise the number of routes has a fixed upper bound.
 */
export interface Ambiguity {
  growth: 'exponential' | 'polynomial';
  /** Leads the engine to the ambiguous part of the pattern. */
  prefix: Word;
  /** Repeating this multiplies the number of routes. */
  pump: Word;
  /** The two states that compete for the same characters. They are equal if one state competes
   *  with itself through two loops. START means the retry from each new starting position. */
  rivals: [number, number];
}

const PAIR_BUDGET = 4_000_000;
const TRIPLE_BUDGET = 6_000_000;
const MAX_FINDINGS = 12;
const MAX_FINDINGS_PER_LOOP_PAIR = 3;

/** Drops duplicates and puts the findings that are easiest to understand first. */
function rank(found: Ambiguity[]): Ambiguity[] {
  // Two loops that compete are easier to explain than a loop that competes with the search.
  const involvesStart = ({ rivals }: Ambiguity) => Number(rivals.includes(START));
  found.sort((a, b) => a.pump.length - b.pump.length
    || involvesStart(a) - involvesStart(b)
    || a.prefix.length - b.prefix.length);
  const distinct = new Map<string, Ambiguity>();
  for (const item of found) {
    const key = `${item.prefix}|${item.pump}`;
    if (!distinct.has(key)) distinct.set(key, item);
  }
  return [...distinct.values()].slice(0, MAX_FINDINGS);
}

/** Groups of states that can all reach each other, which is what a loop looks like here. */
function findLoops({ states, next }: Automaton): Set<number>[] {
  return components(states.keys(), (state) => next[state]!.keys())
    .filter((members) => members.length > 1 || next[members[0]!]!.has(members[0]!))
    .map((members) => new Set(members));
}

/** The shortest string that brings the engine from the start to a state. */
function wordTo(automaton: Automaton, target: number): Word {
  if (target === START) return [];
  const path = shortestPath(START, (state) => state === target, (state) => automaton.next[state]!.keys());
  return path!.map((state) => automaton.states[state]!.mask);
}

/**
 * Walks two copies of the automaton over the same string. If the pair (d, d) can move to a
 * pair of different states and return to (d, d), then d loops to itself along two routes.
 */
export function findExponential(automaton: Automaton): Ambiguity[] {
  const { states, next } = automaton;
  const size = states.length;
  const budget = new Budget(PAIR_BUDGET);
  const mask = (state: number) => states[state]!.mask;
  const findings: Ambiguity[] = [];

  for (const loop of findLoops(automaton)) {
    const inLoop = (state: number) => [...next[state]!.keys()].filter((target) => loop.has(target));

    // The simple case: a single step of the loop can already be taken in two ways.
    for (const from of loop) {
      for (const to of inLoop(from)) {
        if (next[from]!.get(to)! < 2) continue;
        const back = to === from ? [] : shortestPath(to, (state) => state === from, inLoop)!;
        findings.push({
          growth: 'exponential',
          prefix: wordTo(automaton, from),
          pump: [to, ...back].map(mask),
          rivals: [to, to],
        });
      }
    }

    // The general case. Pairs are unordered, since (p, q) and (q, p) mean the same.
    const encode = (p: number, q: number) => Math.min(p, q) * size + Math.max(p, q);
    const first = (pair: number) => Math.floor(pair / size);
    const second = (pair: number) => pair % size;
    const isDiagonal = (pair: number) => first(pair) === second(pair);
    const pairMask = (pair: number) => mask(first(pair)) & mask(second(pair));

    const cache = new Map<number, number[]>();
    const successors = (pair: number): number[] => {
      let targets = cache.get(pair);
      if (!targets) {
        const distinct = new Set<number>();
        const right = inLoop(second(pair));
        for (const p of inLoop(first(pair))) {
          budget.spend(right.length);
          for (const q of right) if (mask(p) & mask(q)) distinct.add(encode(p, q));
        }
        targets = [...distinct];
        cache.set(pair, targets);
      }
      return targets;
    };

    const diagonals = [...loop].map((state) => encode(state, state));
    for (const component of components(diagonals, successors)) {
      if (!component.some(isDiagonal) || component.every(isDiagonal)) continue;
      const members = new Set(component);
      const within = (pair: number) => successors(pair).filter((target) => members.has(target));

      let best: { state: number; path: number[]; split: number } | null = null;
      for (const start of component.filter(isDiagonal)) {
        const away = shortestPath(start, (pair) => !isDiagonal(pair), within);
        if (!away) continue;
        const back = shortestPath(away.at(-1)!, (pair) => pair === start, within)!;
        const path = [...away, ...back];
        if (!best || path.length < best.path.length) {
          best = { state: first(start), path, split: away.at(-1)! };
        }
      }
      if (!best) continue;
      findings.push({
        growth: 'exponential',
        prefix: wordTo(automaton, best.state),
        pump: best.path.map(pairMask),
        rivals: [first(best.split), second(best.split)],
      });
    }
  }
  return rank(findings);
}

/**
 * Walks three copies of the automaton over the same string, from (p, p, q) to (p, q, q). The
 * first copy stays in the loop of p, the last stays in the loop of q, and the middle one
 * crosses over, so the crossing can happen at any repetition of the string.
 */
export function findPolynomial(automaton: Automaton): Ambiguity[] {
  const { states, next } = automaton;
  const size = states.length;
  const budget = new Budget(TRIPLE_BUDGET);
  const mask = (state: number) => states[state]!.mask;
  const maskOfLoop = (loop: Set<number>) => [...loop].reduce((all, state) => all | mask(state), 0n);
  const findings: Ambiguity[] = [];

  const loops = findLoops(automaton);
  const reach = states.map((_, state) => reachable(state, (from) => next[from]!.keys()));

  for (const left of loops) {
    for (const right of loops) {
      const [leftState] = left;
      const [rightState] = right;
      if (left === right || !reach[leftState!]!.has(rightState!)) continue;
      if ((maskOfLoop(left) & maskOfLoop(right)) === 0n) continue;

      const successors = function* (triple: number): Iterable<number> {
        const a = Math.floor(triple / (size * size));
        const b = Math.floor(triple / size) % size;
        const c = triple % size;
        for (const nextA of next[a]!.keys()) {
          if (!left.has(nextA)) continue;
          for (const nextC of next[c]!.keys()) {
            const shared = mask(nextA) & mask(nextC);
            if (!right.has(nextC) || shared === 0n) continue;
            for (const nextB of next[b]!.keys()) {
              budget.spend();
              if ((mask(nextB) & shared) === 0n || !reach[nextB]!.has(rightState!)) continue;
              yield (nextA * size + nextB) * size + nextC;
            }
          }
        }
      };
      const tripleMask = (triple: number) =>
        mask(Math.floor(triple / (size * size))) & mask(Math.floor(triple / size) % size) & mask(triple % size);

      let found = 0;
      search: for (const p of left) {
        for (const q of right) {
          const goal = (p * size + q) * size + q;
          const path = shortestPath((p * size + p) * size + q, (triple) => triple === goal, successors);
          if (!path) continue;
          findings.push({
            growth: 'polynomial',
            prefix: wordTo(automaton, p),
            pump: path.map(tripleMask),
            rivals: [p, q],
          });
          if (++found === MAX_FINDINGS_PER_LOOP_PAIR) break search;
        }
      }
    }
  }
  return rank(findings);
}
