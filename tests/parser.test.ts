import { describe, expect, it } from 'vitest';
import { closeOverCase, complement, contains, fromRanges, single } from '../src/core/charset.ts';
import { RegexSyntaxError, parse } from '../src/core/parser.ts';
import { Random } from './random.ts';

describe('character sets', () => {
  it('merges overlapping and adjacent ranges', () => {
    expect(fromRanges([[5, 9], [1, 2], [3, 4], [8, 12], [20, 21]])).toEqual([[1, 12], [20, 21]]);
  });

  it('complements within the alphabet', () => {
    expect(complement([[0, 3], [7, 9]], 12)).toEqual([[4, 6], [10, 12]]);
    expect(complement(complement([[4, 6]], 12), 12)).toEqual([[4, 6]]);
  });

  it.each([['', 0xffff], ['u', 0x1ffff]])('folds case like the native engine with flags "i%s"', (flag, max) => {
    const unicode = flag === 'u';
    const cased: string[] = [];
    for (let code = 0; code <= max; code++) {
      if (code >= 0xd800 && code <= 0xdfff) continue;
      const char = String.fromCodePoint(code);
      if (char.toUpperCase() !== char || char.toLowerCase() !== char) cased.push(char);
    }
    const all = cased.join('');
    const mismatches = cased.filter((char) => {
      const native = all.match(new RegExp(char, `gi${flag}`))!.join('');
      const set = closeOverCase(single(char.codePointAt(0)!), unicode);
      return native !== cased.filter((other) => contains(set, other.codePointAt(0)!)).join('');
    });
    expect(mismatches).toEqual([]);
  }, 60_000);
});

describe('parser', () => {
  it('records where each part of the pattern is', () => {
    const { root } = parse('ab(c+)');
    expect(root).toMatchObject({
      type: 'seq',
      items: [
        { type: 'char', span: { start: 0, end: 1 } },
        { type: 'char', span: { start: 1, end: 2 } },
        { type: 'group', index: 1, span: { start: 2, end: 6 }, body: { type: 'repeat', min: 1, max: Infinity } },
      ],
    });
  });

  it('knows which capture groups a repetition has to reset', () => {
    expect(parse('(a)(?:(b)(c))*').root).toMatchObject({ items: [{}, { type: 'repeat', groups: [2, 4] }] });
  });

  it('reads \\1 as a reference only if the group exists', () => {
    expect(parse('\\1(a)').root).toMatchObject({ items: [{ type: 'backref', groups: [1] }, {}] });
    expect(parse('\\1').root).toMatchObject({ type: 'char', set: [[1, 1]] });
  });

  it('reports the position of an error', () => {
    expect(() => parse('ab(c')).toThrow(RegexSyntaxError);
    try {
      parse('ab(c');
    } catch (error) {
      expect(error).toMatchObject({ position: 2, message: 'Unterminated group' });
    }
  });

  it.each(['', 'u', 'i'])('accepts exactly what the native parser accepts, with flags "%s"', (flags) => {
    const random = new Random(1);
    const pieces = [
      'a', 'b', '-', '^', '$', '.', '|', '(', ')', '(?:', '(?=', '(?<!', '(?<n>', '[', ']', '[^', '{', '}', '{2}',
      '{2,1}', '{1,}', '{,2}', '*', '+', '?', '\\', '\\d', '\\b', '\\B', '\\1', '\\2', '\\0', '\\01', '\\8', '\\c',
      '\\cA', '\\x4', '\\x41', '\\u004', '\\u0041', '\\u{41}', '\\k<n>', '\\k', '\\p{L}', '\\-', '/', ',', '1', '😀',
    ];
    const mismatches: string[] = [];
    for (let i = 0; i < 40_000; i++) {
      const source = Array.from({ length: 1 + random.integer(7) }, () => random.pick(pieces)).join('');
      if (accepts(() => new RegExp(source, flags)) !== accepts(() => parse(source, flags))) mismatches.push(source);
    }
    expect(mismatches).toEqual([]);
  });
});

function accepts(construct: () => unknown): boolean {
  try {
    construct();
    return true;
  } catch {
    return false;
  }
}
