import { describe, expect, it } from 'vitest';
import { analyze } from '../src/core/analyze.ts';
import { buildAutomaton, countMatches } from '../src/core/automaton.ts';
import { compile, countRoutes, toChars } from '../src/core/matcher.ts';
import { parse } from '../src/core/parser.ts';
import { REGULAR, Random, randomPattern } from './random.ts';

describe('automaton', () => {
  it('counts exactly as many routes as the backtracking engine explores', () => {
    const random = new Random(7);
    let ambiguous = 0;
    for (let i = 0; i < 3_000; i++) {
      const source = `^(?:${randomPattern(random, REGULAR, 2)})`;
      const regex = parse(source);
      const automaton = buildAutomaton(regex);
      const text = random.text('aab', 6);
      const input = toChars(text, false);
      const routes = countRoutes(compile(regex), input).get(input.length) ?? 0;
      expect(countMatches(automaton, input), `${source} on "${text}"`).toBe(routes);
      if (routes > 1) ambiguous++;
    }
    expect(ambiguous).toBeGreaterThan(200);
  });

  it('distinguishes the two routes in nested loops', () => {
    const { next } = buildAutomaton(parse('^(a*)*$'));
    expect(next[1]!.get(1)).toBe(2);
  });
});

describe('analyze', () => {
  it.each([
    ['^(a+)+$'],
    ['^(a|a)*$'],
    ['^(\\w+\\s?)*$'],
    ['^([a-zA-Z0-9_.-])+@(([a-zA-Z0-9-])+.)+([a-zA-Z0-9]{2,4})+$'],
    ['(x+x+)+y'],
    ['^(?=(a+)+b)a'],
    ['^(ab|a|b)*c'],
    ['^(a{1,50}){1,50}$'],
    ['(?:(a+)+b|a)'],
  ])('finds exponential backtracking in /%s/', (source) => {
    expect(analyze(source).verdict).toBe('exponential');
  });

  it.each([
    ['\\s+$', 2],
    ['^[\\s\\u200c]+|[\\s\\u200c]+$', 2], // Took Stack Overflow down in 2016.
    ['^\\s*\\s*\\s*$', 3],
    ['^.*.*=.*$', 3],
    ['^\\d+\\d+$', 2],
    ['(?:.*).*x', 3],
  ])('finds polynomial backtracking in /%s/', (source, degree) => {
    const { attack } = analyze(source);
    expect(attack?.growth).toEqual({ kind: 'polynomial', degree });
  });

  it('reports a high degree polynomial as such, not as exponential', () => {
    expect(analyze('(.*,){11}P').attack?.growth.kind).toBe('polynomial');
  });

  it('avoids characters that would let the attack match by accident', () => {
    // "aaaa" matches at once; only a pump without a, b forces the engine to retry.
    expect(analyze('.{0,2}.{2,}[ab]').verdict).toBe('polynomial');
  });

  it('still looks for polynomial attacks when an exponential candidate leads nowhere', () => {
    // (a+)+ at the end can always succeed, but \s+x can fail after every space.
    expect(analyze('\\s+x(a+)+').verdict).toBe('polynomial');
  });

  it.each([
    ['^\\d{4}-\\d{2}-\\d{2}$'],
    ['^[a-z]+$'],
    ['^(?:[a-z]+\\.)*[a-z]+$'],
    ['^"(?:[^"\\\\]|\\\\.)*"$'],
    ['foo|bar'],
  ])('proves /%s/ linear', (source) => {
    expect(analyze(source).verdict).toBe('linear');
  });

  it('does not raise an alarm when an ambiguous pattern cannot fail', () => {
    expect(analyze('a+').verdict).toBe('noAttackFound');
    expect(analyze('^(a+)+').verdict).toBe('noAttackFound');
  });

  it('does not claim proof for what the automaton cannot model', () => {
    const { verdict, approximations } = analyze('^(a)b\\1$');
    expect(verdict).toBe('noAttackFound');
    expect(approximations).toEqual(['backreference']);
  });

  it('points at the two places that compete', () => {
    const { rivals } = analyze('^\\w*[a-z]*$');
    expect(rivals).toEqual([{ start: 1, end: 3 }, { start: 4, end: 9 }]);
  });

  it('works on code points under the u flag', () => {
    const { attack } = analyze('^(😀+)+$', 'u');
    expect(attack?.probe.pump).toEqual([0x1f600]);
  });
});
