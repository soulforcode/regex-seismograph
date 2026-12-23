import { describe, expect, it } from 'vitest';
import { analyze } from '../src/core/analyze.ts';
import { buildInput } from '../src/core/attack.ts';
import { search, compile, toChars } from '../src/core/matcher.ts';
import { REGULAR, Random, randomPattern } from './random.ts';

const LETTERS = ['a', 'b', 'c'];
const PUMPS = [...LETTERS, ...LETTERS.flatMap((x) => LETTERS.map((y) => x + y))];
const ENDINGS = ['', '!', 'ab!'];
const PATTERNS = 300;

/**
 * Checks each verdict on random patterns against the matcher itself: a claimed attack has to
 * be slow, and a pattern proved linear has to stay fast on every short pump and ending.
 */
describe('verdicts on random patterns', () => {
  const random = new Random(99);
  const cases = Array.from({ length: PATTERNS }, () => {
    const start = random.next() < 0.7 ? '^' : '';
    const end = random.next() < 0.7 ? '$' : '';
    return analyze(`${start}(?:${randomPattern(random, REGULAR, 2)})${end}`);
  });
  const withVerdict = (verdict: string) => cases.filter((item) => item.verdict === verdict);

  it('exponential attacks need a million steps within 40 repetitions', () => {
    const found = withVerdict('exponential');
    const tooFast = found.filter(({ regex, attack }) => {
      const input = buildInput(attack!.probe, 40);
      return search(compile(regex), input, { maxSteps: 1e6 }).status !== 'limit';
    });
    expect(tooFast.map(({ regex }) => regex.source)).toEqual([]);
    expect(found.length).toBeGreaterThan(30);
  });

  it('polynomial attacks cost clearly more than double when the input doubles', () => {
    const found = withVerdict('polynomial');
    const tooFast = found.filter(({ regex, attack }) => {
      const program = compile(regex);
      const run = (repeats: number) => search(program, buildInput(attack!.probe, repeats), { maxSteps: 5e6 });
      const long = run(64);
      return long.status !== 'limit' && long.steps / run(32).steps < 2.4;
    });
    expect(tooFast.map(({ regex }) => regex.source)).toEqual([]);
    expect(found.length).toBeGreaterThan(30);
  });

  it('no short input refutes a proof of linearity', () => {
    const found = withVerdict('linear');
    const refuted = found.flatMap(({ regex }) => {
      const program = compile(regex);
      return PUMPS.flatMap((pump) => ENDINGS.filter((end) => {
        const cost = (repeats: number) => search(program, toChars(pump.repeat(repeats) + end, false)).steps;
        // Comparing increases cancels fixed costs: 2 for linear growth, 4 for quadratic.
        const [short, medium, long] = [cost(80), cost(160), cost(320)];
        return long - medium > 2.5 * Math.max(1, medium - short);
      }).map((end) => `/${regex.source}/ on (${pump})* ${end}`));
    });
    expect(refuted).toEqual([]);
    expect(found.length).toBeGreaterThan(30);
  });

  it('rarely misses an attack when a short one exists', () => {
    const missed = withVerdict('noAttackFound').filter(({ regex }) => {
      const program = compile(regex);
      const cost = (text: string) => search(program, toChars(text, false), { maxSteps: 1e6 }).steps;
      return PUMPS.some((pump) => ENDINGS.some((end) =>
        cost(pump.repeat(160) + end) / cost(pump.repeat(80) + end) > 2.6));
    });
    // Choosing the characters and the ending of an attack is a heuristic, which is why this
    // verdict is worded as "no attack found" and not as a proof.
    expect(missed.length).toBeLessThanOrEqual(PATTERNS * 0.01);
  });
});
