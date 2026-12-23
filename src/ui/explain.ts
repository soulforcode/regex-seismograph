import type { Analysis } from '../core/analyze.ts';
import type { Probe } from '../core/attack.ts';

/** Text in which `backticks` mark code. */
export type Prose = string;

export interface Explanation {
  tone: 'danger' | 'warning' | 'good' | 'neutral';
  title: string;
  summary: Prose;
  cause: Prose;
  fix: Prose | null;
  notes: Prose[];
}

export function explain(analysis: Analysis): Explanation {
  const { attack, rivals, regex } = analysis;
  const notes = describeApproximations(analysis);

  if (attack && rivals) {
    const [left, right] = rivals.map((span) => span && regex.source.slice(span.start, span.end));
    const pump = visible(attack.probe.pump);
    if (attack.growth.kind === 'exponential') {
      const base = attack.growth.base.toFixed(1).replace(/\.0$/, '');
      const sameSpot = rivals[0]?.start === rivals[1]?.start;
      return {
        tone: 'danger',
        title: 'Exponential backtracking',
        summary: `Each extra \`${pump}\` multiplies the engine's work by about ${base}.`,
        cause: sameSpot
          ? `Two loops can repeat \`${left}\`. When the match fails, the engine tries every way of dividing the text between them.`
          : `\`${left}\` and \`${right}\` can read the same characters inside one loop. Every pass can go either way, and when the match fails the engine tries every combination.`,
        fix: sameSpot
          ? 'Let one loop do the repeating: `(a+)+` matches the same text as `a+`.'
          : 'Make sure the two parts cannot read the same characters, or remove one of them.',
        notes,
      };
    }
    const { degree } = attack.growth;
    return {
      tone: 'warning',
      title: `Polynomial backtracking, about n${superscript(degree)}`,
      summary: `Doubling the input makes the engine work about ${2 ** degree} times as hard.`,
      cause: left === null
        ? `\`${right}\` repeats, but nothing fixes where the match begins. After failing, the engine starts again one character later and reads the same text again.`
        : `\`${left}\` and \`${right}\` repeat and can read the same characters. When the match fails, the engine tries every place where one could stop and the other begin.`,
      fix: left === null
        ? 'Anchor the pattern with `^`, put a limit on the repetition, or do this step with string methods.'
        : 'Merge the two loops, or make sure they cannot read the same characters.',
      notes,
    };
  }

  switch (analysis.verdict) {
    case 'linear':
      return {
        tone: 'good',
        title: 'Safe: linear time',
        summary: 'The work grows in step with the length of the input.',
        cause: 'No loop can read the same text in more than one way, so the number of routes has a fixed limit whatever the input is.',
        fix: null,
        notes,
      };
    case 'inconclusive':
      return {
        tone: 'neutral',
        title: 'Too large to decide',
        summary: 'The search ran out of its time budget before it reached an answer.',
        cause: 'The trace shows an ordinary input, not an attack. Try the loops of this pattern one at a time.',
        fix: null,
        notes,
      };
    default:
      return {
        tone: 'neutral',
        title: 'No attack found',
        summary: 'Every input that was tried finished quickly. This is not a proof.',
        cause: analysis.approximations.length > 0
          ? 'This pattern uses a feature that the automaton cannot describe exactly, so safety cannot be proved.'
          : 'Some text can be read in more than one way, but the match succeeds before the engine has to try them all.',
        fix: null,
        notes,
      };
  }
}

function describeApproximations({ approximations, attack }: Analysis): Prose[] {
  const notes: Prose[] = [];
  if (approximations.includes('counter') && attack) {
    notes.push('Long counted repetitions such as `{1,500}` are treated as endless. The growth levels off once the counter runs out.');
  }
  if (approximations.includes('backreference')) notes.push('Backreferences are run by the matcher, but not covered by the proof.');
  if (approximations.includes('lookbehind')) notes.push('Loops inside a lookbehind are not analysed.');
  return notes;
}

const superscript = (value: number) => String(value).replace(/\d/g, (digit) => '⁰¹²³⁴⁵⁶⁷⁸⁹'[Number(digit)]!);

export const toText = (chars: readonly number[]) => chars.map((char) => String.fromCodePoint(char)).join('');

/** Shows spaces and control characters, which would otherwise be invisible. */
export function visible(chars: readonly number[]): string {
  return chars.map((char) => {
    if (char === 0x20) return '␣';
    if (char === 0x0a) return '↵';
    if (char > 0x20 && char !== 0x7f && !(char >= 0xd800 && char <= 0xdfff) && !/\s/.test(String.fromCodePoint(char))) {
      return String.fromCodePoint(char);
    }
    return `U+${char.toString(16).toUpperCase().padStart(4, '0')}`;
  }).join('');
}

/** How often to repeat the pump so that the attack costs the engine roughly a billion steps. */
export function freezingRepeats({ attack }: Analysis): number {
  const steps = 1e9;
  if (!attack) return 1000;
  if (attack.growth.kind === 'exponential') return Math.ceil(Math.log(steps) / Math.log(attack.growth.base));
  return Number((steps ** (1 / attack.growth.degree)).toPrecision(1));
}

/** One line of JavaScript that reproduces the attack anywhere. */
export function toJavaScript({ regex, probe }: Pick<Analysis, 'regex'> & { probe: Probe }, repeats: number): string {
  const quote = (chars: readonly number[]) => JSON.stringify(toText(chars));
  const parts = [`${quote(probe.pump)}.repeat(${repeats})`];
  if (probe.prefix.length > 0) parts.unshift(quote(probe.prefix));
  if (probe.suffix.length > 0) parts.push(quote(probe.suffix));
  return `${new RegExp(regex.source, regex.flagText)}.test(${parts.join(' + ')})`;
}
