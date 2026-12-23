import { describe, expect, it } from 'vitest';
import { analyze } from '../src/core/analyze.ts';
import { explain, freezingRepeats, toJavaScript, visible } from '../src/ui/explain.ts';
import { formatDuration, summarize } from '../src/ui/timing.ts';

describe('explanations', () => {
  it('names the loop that competes with itself', () => {
    const { tone, cause } = explain(analyze('^(a+)+$'));
    expect(tone).toBe('danger');
    expect(cause).toContain('Two loops can repeat `a`');
  });

  it('names both sides when two parts compete', () => {
    expect(explain(analyze('^\\w*[a-z]*$')).cause).toContain('`\\w` and `[a-z]` repeat');
  });

  it('blames the missing anchor when a loop competes with the search', () => {
    expect(explain(analyze('\\s+$')).cause).toContain('nothing fixes where the match begins');
  });

  it('does not call an unproved pattern safe', () => {
    expect(explain(analyze('^(a)\\1$')).summary).toContain('not a proof');
  });

  it('makes invisible characters visible', () => {
    expect(visible([0x20, 0x61, 0x0a, 0x09, 0x1f600])).toBe('␣a↵U+0009😀');
  });

  it('writes an attack that JavaScript can run', () => {
    const analysis = analyze('^/(a+)+$');
    const code = toJavaScript(analysis, 5);
    expect(code).toBe('/^\\/(a+)+$/.test("/a" + "a".repeat(5) + "!")');
    expect(new Function(`return ${code}`)()).toBe(false);
  });

  it('suggests about thirty repeats when the work doubles each time', () => {
    expect(freezingRepeats(analyze('^(a+)+$'))).toBe(30);
  });
});

describe('timing summary', () => {
  it.each([[0.004, 'under 0.01 ms'], [0.05, '0.05 ms'], [2.34, '2.3 ms'], [1500, '1.5 seconds'], [7_200_000, '2 hours'], [1e30, 'more than a million years']])(
    'formats %d ms as "%s"', (ms, text) => expect(formatDuration(ms)).toBe(text));

  it('says so when the engine had to be stopped', () => {
    const samples = [{ repeats: 30, length: 31, ms: 3000, stopped: true }];
    expect(summarize(samples, analyze('foo'))).toBe('31 characters took more than 3 seconds.');
  });
});
