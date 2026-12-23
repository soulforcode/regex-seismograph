/** Seeded random patterns, so a failing fuzz test fails the same way every time. */
export class Random {
  private state: number;

  constructor(seed: number) {
    this.state = seed;
  }

  /** The mulberry32 generator. */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) | 0;
    let t = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  }

  integer(below: number): number {
    return Math.floor(this.next() * below);
  }

  pick<T>(items: readonly T[]): T {
    return items[this.integer(items.length)]!;
  }

  text(alphabet: string, maxLength: number): string {
    return Array.from({ length: this.integer(maxLength + 1) }, () => this.pick([...alphabet])).join('');
  }
}

export interface PatternOptions {
  atoms: string[];
  quantifiers: string[];
  groups: string[];
}

export const EVERYTHING: PatternOptions = {
  atoms: ['a', 'b', 'c', 'A', '.', '[ab]', '[^a]', '[a-c]', '\\w', '\\W', '\\s', '\\b', '\\B', '^', '$', '\\1', '\\2', '-'],
  quantifiers: ['*', '+', '?', '*?', '+?', '??', '{2}', '{1,2}', '{0,2}?', '{2,}', '{0}'],
  groups: ['(', '(', '(?:', '(?=', '(?!', '(?<=', '(?<!'],
};

/** Patterns made only of what the automaton models exactly. */
export const REGULAR: PatternOptions = {
  atoms: ['a', 'b', 'a', '[ab]', '.', 'c'],
  quantifiers: ['*', '+', '?', '*?', '+?', '??', '{2}', '{1,3}', '{0,2}', '{2,}', '{0}'],
  groups: ['(', '(?:'],
};

export function randomPattern(random: Random, options: PatternOptions, depth = 3): string {
  const terms = Array.from({ length: 1 + random.integer(3) }, () => {
    let term: string;
    let quantifiable = true;
    if (depth > 0 && random.next() < 0.45) {
      const open = random.pick(options.groups);
      quantifiable = !/^\(\?<?[=!]/.test(open);
      term = `${open}${randomPattern(random, options, depth - 1)})`;
    } else {
      term = random.pick(options.atoms);
      quantifiable = !['^', '$', '\\b', '\\B'].includes(term);
    }
    return quantifiable && random.next() < 0.45 ? term + random.pick(options.quantifiers) : term;
  });
  const sequence = terms.join('');
  if (random.next() > 0.25) return sequence;
  return `${sequence}|${random.next() < 0.2 ? '' : randomPattern(random, options, depth - 1 < 0 ? 0 : depth - 1)}`;
}
