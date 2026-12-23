import { Alphabet } from './alphabet.ts';
import type { CharSet } from './charset.ts';
import { isAnchored } from './matcher.ts';
import type { Node, Regex, Span } from './parser.ts';

/**
 * A position automaton (Glushkov's construction) that also counts routes.
 *
 * Each state is one place in the pattern that reads a character, and there are no empty
 * transitions. A textbook automaton only records *whether* one state can follow another. Here
 * every transition carries *in how many ways* it can, because that is exactly what a
 * backtracking engine has to retry: in `(a*)*` the only state follows itself in two ways,
 * through the inner loop and through the outer one.
 */
export interface Automaton {
  /** State 0 stands for "no match started yet"; the others read characters. */
  states: State[];
  /** For each state, the states that can follow it and the number of distinct routes. */
  next: Map<number, number>[];
  /** Routes from each state to the end of the pattern. */
  accepting: Map<number, number>;
  alphabet: Alphabet;
  /** Reasons the automaton does not describe the pattern exactly. */
  approximations: Approximation[];
}

export interface State {
  /** Where the character is in the pattern; null for state 0. */
  span: Span | null;
  /** The characters this state can read, as a bit mask over the alphabet's classes. */
  mask: bigint;
}

export type Approximation = 'backreference' | 'lookbehind' | 'counter';

export const START = 0;

/** Route counts only need to be told apart from 0 and 1, so they stop growing here. */
const MAX_ROUTES = 1e6;
const MAX_STATES = 400;
/** Longest bounded repetition that is unrolled; tried in order until the automaton is small. */
const UNROLL_LIMITS = [20, 10, 5, 2, 1];

/** A piece of the automaton: how it can be entered, left, and skipped entirely. */
interface Fragment {
  skip: number;
  first: Map<number, number>;
  last: Map<number, number>;
}

const EMPTY: Fragment = { skip: 1, first: new Map(), last: new Map() };

export function buildAutomaton(regex: Regex): Automaton {
  for (const limit of UNROLL_LIMITS) {
    const automaton = new Builder(regex, limit).build();
    if (automaton) return automaton;
  }
  throw new Error('This pattern is too large to analyse');
}

class Builder {
  private readonly regex: Regex;
  private readonly unrollLimit: number;
  private readonly sets: CharSet[] = [];
  private readonly spans: (Span | null)[] = [];
  private readonly next: Map<number, number>[] = [];
  private readonly approximations = new Set<Approximation>();

  constructor(regex: Regex, unrollLimit: number) {
    this.regex = regex;
    this.unrollLimit = unrollLimit;
  }

  build(): Automaton | null {
    const { regex } = this;
    this.addState([[0, regex.maxChar]], null);
    const whole = this.fragment(regex.root);
    if (this.sets.length > MAX_STATES) return null;

    // An unanchored search retries the pattern at every position. That is the same as
    // starting with a loop that skips any number of characters first.
    if (!isAnchored(regex)) this.next[START]!.set(START, 1);
    for (const [state, routes] of whole.first) this.next[START]!.set(state, routes);

    const alphabet = new Alphabet(this.sets, regex.maxChar);
    return {
      states: this.sets.map((_, i) => ({ span: this.spans[i]!, mask: alphabet.masks[i]! })),
      next: this.next,
      accepting: whole.skip > 0 ? addRoutes(whole.last, [[START, whole.skip]]) : whole.last,
      alphabet,
      approximations: [...this.approximations],
    };
  }

  private addState(set: CharSet, span: Span | null): number {
    this.sets.push(set);
    this.spans.push(span);
    this.next.push(new Map());
    return this.sets.length - 1;
  }

  private fragment(node: Node): Fragment {
    if (this.sets.length > MAX_STATES) return EMPTY;
    switch (node.type) {
      case 'empty':
      case 'assert':
        // Assertions only ever rule routes out. Ignoring them can add false alarms, which the
        // attack search then dismisses, but cannot hide a real problem.
        return EMPTY;
      case 'char': {
        const state = this.addState(node.set, node.span);
        return { skip: 0, first: new Map([[state, 1]]), last: new Map([[state, 1]]) };
      }
      case 'group':
        return this.fragment(node.body);
      case 'seq':
        return node.items.reduce<Fragment>((left, item) => this.concat(left, this.fragment(item)), EMPTY);
      case 'alt': {
        const options = node.options.map((option) => this.fragment(option));
        return {
          skip: options.reduce((sum, option) => sum + option.skip, 0),
          first: addRoutes(...options.map((option) => option.first)),
          last: addRoutes(...options.map((option) => option.last)),
        };
      }
      case 'look':
        if (node.behind) {
          this.approximations.add('lookbehind');
          return EMPTY;
        }
        // The engine explores a lookahead from the current position and then returns to it:
        // the routes inside can be entered but never lead out.
        return { skip: 1, first: this.fragment(node.body).first, last: new Map() };
      case 'backref':
        this.approximations.add('backreference');
        return EMPTY;
      case 'repeat':
        return this.repeat(node.body, node.min, node.max);
    }
  }

  private concat(left: Fragment, right: Fragment): Fragment {
    this.connect(left.last, right.first);
    return {
      skip: left.skip * right.skip,
      first: addRoutes(left.first, scale(right.first, left.skip)),
      last: addRoutes(right.last, scale(left.last, right.skip)),
    };
  }

  private connect(from: Map<number, number>, to: Map<number, number>): void {
    for (const [state, routes] of from) {
      this.next[state] = addRoutes(this.next[state]!, scale(to, routes));
    }
  }

  private repeat(body: Node, min: number, max: number): Fragment {
    const limit = this.unrollLimit;
    if (min > limit || (max > limit && max !== Infinity)) this.approximations.add('counter');
    const copies = Math.min(min, limit);

    let result = EMPTY;
    if (max > limit) {
      for (let i = 1; i < copies; i++) result = this.concat(result, this.fragment(body));
      return this.concat(result, this.loop(body, copies > 0));
    }
    for (let i = 0; i < copies; i++) result = this.concat(result, this.fragment(body));
    let optional = EMPTY;
    for (let i = copies; i < max; i++) {
      // Optional iterations may not be empty (the engine rejects those), so drop the skip.
      const iteration = { ...this.fragment(body), skip: 0 };
      optional = { ...this.concat(iteration, optional), skip: 1 };
    }
    return this.concat(result, optional);
  }

  /** `body*`, or `body+` when the first iteration is required. */
  private loop(body: Node, required: boolean): Fragment {
    const { skip, first, last } = this.fragment(body);
    this.connect(last, first);
    if (!required) return { skip: 1, first, last };
    // The required iteration may match nothing, and a later one can then still read input.
    return { skip, first: scale(first, 1 + skip), last };
  }
}

function addRoutes(...sources: Iterable<readonly [number, number]>[]): Map<number, number> {
  const total = new Map<number, number>();
  for (const source of sources) {
    for (const [state, routes] of source) {
      total.set(state, Math.min(MAX_ROUTES, (total.get(state) ?? 0) + routes));
    }
  }
  return total;
}

function scale(routes: Map<number, number>, factor: number): Map<number, number> {
  if (factor === 0) return new Map();
  return new Map([...routes].map(([state, count]) => [state, Math.min(MAX_ROUTES, count * factor)]));
}

/** Counts the routes by which the pattern matches exactly `input`, starting at its first character. */
export function countMatches(automaton: Automaton, input: readonly number[]): number {
  let routes = new Map<number, number>([[START, 1]]);
  for (const char of input) {
    const mask = automaton.alphabet.maskOf(char);
    const following = new Map<number, number>();
    for (const [from, count] of routes) {
      for (const [to, ways] of automaton.next[from]!) {
        if (to === START || (automaton.states[to]!.mask & mask) === 0n) continue;
        following.set(to, (following.get(to) ?? 0) + count * ways);
      }
    }
    routes = following;
  }
  let total = 0;
  for (const [state, count] of routes) total += count * (automaton.accepting.get(state) ?? 0);
  return total;
}
