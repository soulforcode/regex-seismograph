import { describe, expect, it } from 'vitest';
import { type Program, compile, search, toChars } from '../src/core/matcher.ts';
import { parse } from '../src/core/parser.ts';
import { EVERYTHING, Random, randomPattern } from './random.ts';

/** Runs our engine and returns the match as the native `exec` would, or 'limit'. */
function exec(program: Program, text: string): (string | undefined)[] | null | 'limit' {
  const chars = toChars(text, program.regex.flags.unicode);
  const { status, captures } = search(program, chars, { maxSteps: 50_000 });
  if (status === 'limit') return 'limit';
  if (status === 'fail') return null;
  const groups: (string | undefined)[] = [];
  for (let i = 0; i < captures.length; i += 2) {
    const [start, end] = [captures[i]!, captures[i + 1]!];
    groups.push(start < 0 || end < 0 ? undefined : String.fromCodePoint(...chars.slice(start, end)));
  }
  return groups;
}

function native(source: string, flags: string, text: string): (string | undefined)[] | null {
  const match = new RegExp(source, flags).exec(text);
  return match && [...match];
}

describe('matcher', () => {
  it.each([
    ['captures reset on each iteration', '(?:(a)|b)*', '', 'ab'],
    ['an empty iteration ends the loop', '(a*)*', '', 'b'],
    ['a required iteration may be empty', '(a?){3}', '', 'aa'],
    ['lazy quantifiers prefer to stop', '<(.+?)>', '', '<a><b>'],
    ['lookahead captures survive', '(?=(a+))a*b\\1', '', 'baaabac'],
    ['negative lookahead captures do not', '(.*?)a(?!(a+)b\\2c)\\2(.*)', '', 'baaabaac'],
    ['lookbehind reads right to left', '(?<=(\\d+)(\\d+))$', '', '1053'],
    ['backreferences ignore case under i', '(ab)\\1', 'i', 'abAB'],
    ['multiline anchors', '^b$', 'm', 'a\nb\nc'],
    ['astral characters count once under u', '^.$', 'u', '😀'],
    ['the long s is a word character under iu', '\\w', 'iu', 'ſ'],
    ['\\b on both sides', '\\bfoo\\b', '', 'a foo b'],
    ['a named group in either branch', '(?:(?<x>a)|(?<y>b))\\k<x>', '', 'bb'],
  ])('%s', (_, source, flags, text) => {
    expect(exec(compile(parse(source, flags)), text)).toEqual(native(source, flags, text));
  });

  it.each(['', 'i', 'm', 's', 'u', 'iu', 'y'])('agrees with the native engine on random patterns, flags "%s"', (flags) => {
    const random = new Random(42);
    const mismatches: string[] = [];
    let compared = 0;
    for (let i = 0; i < 6_000; i++) {
      const source = randomPattern(random, EVERYTHING);
      if (flags.includes('u') && !isValid(source, flags)) continue;
      const program = compile(parse(source, flags));
      for (let j = 0; j < 4; j++) {
        const text = random.text('aabbcA -\n', 9);
        const ours = exec(program, text);
        if (ours === 'limit') continue;
        if (JSON.stringify(ours) !== JSON.stringify(native(source, flags, text))) {
          mismatches.push(`/${source}/${flags} on ${JSON.stringify(text)}`);
        }
        compared++;
      }
    }
    expect(mismatches).toEqual([]);
    expect(compared).toBeGreaterThan(10_000);
  });

  it('stops at the step budget instead of hanging', () => {
    const input = toChars('a'.repeat(100), false);
    expect(search(compile(parse('^(a+)+$')), toChars('a'.repeat(100) + '!', false), { maxSteps: 1000 }).status).toBe('limit');
    expect(search(compile(parse('^(a+)+$')), input, { maxSteps: 10_000 }).status).toBe('match');
  });

  it('reports every character it reads, in order', () => {
    const reads: [number, boolean][] = [];
    const onRead = (position: number, matched: boolean) => reads.push([position, matched]);
    search(compile(parse('^a*b')), toChars('aac', false), { onRead });
    // Greedy a* takes both, fails on c, then b is tried at 2, 1 and 0.
    expect(reads).toEqual([[0, true], [1, true], [2, false], [2, false], [1, false], [0, false]]);
  });
});

function isValid(source: string, flags: string): boolean {
  try {
    new RegExp(source, flags);
    return true;
  } catch {
    return false;
  }
}
