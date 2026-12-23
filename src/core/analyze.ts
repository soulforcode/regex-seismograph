import { type Ambiguity, findExponential, findPolynomial } from './ambiguity.ts';
import { type Attack, type Probe, findAttack, spell } from './attack.ts';
import { type Approximation, type Automaton, START, buildAutomaton } from './automaton.ts';
import { BudgetExceeded, shortestPath } from './graph.ts';
import { compile } from './matcher.ts';
import { type Regex, type Span, parse } from './parser.ts';

export type Verdict =
  /** An input was found and its step count was confirmed to explode. */
  | 'exponential'
  | 'polynomial'
  /** The automaton has bounded ambiguity, so no input can blow up. */
  | 'linear'
  /** Ambiguity exists, or the automaton is inexact, but no slow input was found. */
  | 'noAttackFound'
  /** The pattern is too large for the search budget. */
  | 'inconclusive';

export interface Analysis {
  regex: Regex;
  verdict: Verdict;
  attack: Attack | null;
  /** An input to demonstrate the engine with: the attack if there is one, else a typical one. */
  probe: Probe;
  /** The two places in the pattern that compete; null stands for the start of the search. */
  rivals: [Span | null, Span | null] | null;
  approximations: Approximation[];
}

export function analyze(source: string, flags = ''): Analysis {
  const regex = parse(source, flags);
  const automaton = buildAutomaton(regex);
  const { approximations } = automaton;
  const partial = { regex, approximations };

  const ambiguities: Ambiguity[] = [];
  let attack: Attack | null = null;
  try {
    const program = compile(regex);
    for (const find of [findExponential, findPolynomial]) {
      const found = find(automaton);
      ambiguities.push(...found);
      attack ??= findAttack(program, found, automaton.alphabet);
      if (attack) break;
    }
  } catch (error) {
    if (!(error instanceof BudgetExceeded)) throw error;
    const probe = typicalProbe(automaton);
    return { ...partial, verdict: 'inconclusive', attack: null, probe, rivals: null };
  }

  if (attack) {
    const [p, q] = attack.ambiguity.rivals;
    const spanOf = (state: number) => automaton.states[state]!.span;
    const verdict = attack.growth.kind;
    return { ...partial, verdict, attack, probe: attack.probe, rivals: [spanOf(p), spanOf(q)] };
  }

  // Unrolled counters and ignored assertions only ever add routes, so they cannot hide a
  // problem. Backreferences and lookbehinds do work the automaton does not see.
  const exact = approximations.every((reason) => reason === 'counter');
  const verdict = ambiguities.length === 0 && exact ? 'linear' : 'noAttackFound';
  const [first] = ambiguities;
  const probe = first
    ? { ...spell(first, (mask) => automaton.alphabet.pick(mask)), suffix: automaton.alphabet.breakers().slice(0, 1) }
    : typicalProbe(automaton);
  return { ...partial, verdict, attack: null, probe, rivals: null };
}

/** Exercises the first loop of a harmless pattern, or just walks through it. */
function typicalProbe({ states, next, alphabet }: Automaton): Probe {
  const suffix = alphabet.breakers().slice(0, 1);
  const word = (path: number[] | null) => (path ?? []).map((state) => alphabet.pick(states[state]!.mask));
  const successors = (state: number) => next[state]!.keys();

  for (let state = 1; state < states.length; state++) {
    const loop = shortestPath(state, (at) => at === state, successors);
    const way = loop && shortestPath(START, (at) => at === state, successors);
    if (way) return { prefix: word(way), pump: word(loop), suffix };
  }
  const longest = shortestPath(START, (state) => state === states.length - 1, successors);
  const pump = word(longest);
  return { prefix: [], pump: pump.length > 0 ? pump : [alphabet.pick(states[START]!.mask)], suffix };
}
