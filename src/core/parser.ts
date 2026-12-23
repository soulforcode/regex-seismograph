import {
  type CharSet, type Range, DIGIT, LINE_TERMINATOR, MAX_CODE_POINT, MAX_CODE_UNIT, SPACE, WORD,
  closeOverCase, complement, fromRanges, single, unicodeProperty,
} from './charset.ts';

/** Offsets into the pattern source, so results can point back at what the user typed. */
export interface Span {
  readonly start: number;
  readonly end: number;
}

export type Node =
  | { type: 'empty'; span: Span }
  | { type: 'char'; set: CharSet; span: Span }
  | { type: 'seq'; items: Node[]; span: Span }
  | { type: 'alt'; options: Node[]; span: Span }
  | { type: 'group'; index: number | null; name: string | null; body: Node; span: Span }
  | RepeatNode
  | { type: 'assert'; kind: 'start' | 'end' | 'word' | 'notWord'; span: Span }
  | { type: 'look'; behind: boolean; negate: boolean; body: Node; span: Span }
  | { type: 'backref'; groups: number[]; span: Span };

export interface RepeatNode {
  type: 'repeat';
  min: number;
  max: number;
  greedy: boolean;
  body: Node;
  /** Capture groups inside the body, as [first, afterLast). They reset on every iteration. */
  groups: Range;
  span: Span;
}

export interface Flags {
  ignoreCase: boolean;
  multiline: boolean;
  dotAll: boolean;
  unicode: boolean;
  sticky: boolean;
}

export interface Regex {
  source: string;
  flagText: string;
  flags: Flags;
  root: Node;
  groupCount: number;
  /** What `\w` means under these flags; `\b` needs it too. */
  wordSet: CharSet;
  maxChar: number;
}

export class RegexSyntaxError extends Error {
  readonly position: number;

  constructor(message: string, position: number) {
    super(message);
    this.name = 'RegexSyntaxError';
    this.position = position;
  }
}

export function parseFlags(text: string): Flags {
  const seen = new Set<string>();
  for (const flag of text) {
    if (flag === 'v') throw new RegexSyntaxError('The v flag is not supported yet', 0);
    if (!'dgimsuy'.includes(flag)) throw new RegexSyntaxError(`Unknown flag "${flag}"`, 0);
    if (seen.has(flag)) throw new RegexSyntaxError(`Flag "${flag}" is repeated`, 0);
    seen.add(flag);
  }
  return {
    ignoreCase: seen.has('i'),
    multiline: seen.has('m'),
    dotAll: seen.has('s'),
    unicode: seen.has('u'),
    sticky: seen.has('y'),
  };
}

export function parse(source: string, flagText = ''): Regex {
  return new Parser(source, flagText).parse();
}

const CONTROL_ESCAPES: Record<string, number> = { t: 9, n: 10, v: 11, f: 12, r: 13 };
const QUANTIFIER_BRACES = /\{(\d+)(?:(,)(\d*))?\}/y;

/**
 * A recursive descent parser for JavaScript regular expressions, including the legacy
 * syntax (Annex B) that only applies without the `u` flag, such as a literal `{`.
 */
class Parser {
  private readonly source: string;
  private readonly flagText: string;
  private position = 0;
  private groupsOpened = 0;
  private readonly flags: Flags;
  private readonly groupTotal: number;
  private readonly groupsByName = new Map<string, number[]>();
  private readonly maxChar: number;
  private readonly wordSet: CharSet;

  constructor(source: string, flagText: string) {
    this.source = source;
    this.flagText = flagText;
    this.flags = parseFlags(flagText);
    this.maxChar = this.flags.unicode ? MAX_CODE_POINT : MAX_CODE_UNIT;
    // Under both `i` and `u`, \w also matches the two non-ASCII letters that fold to s and k.
    this.wordSet = this.flags.unicode ? this.fold(WORD) : WORD;
    this.groupTotal = this.scanGroups();
  }

  parse(): Regex {
    const root = this.parseAlternatives();
    if (this.position < this.source.length) this.fail('Unmatched ")"');
    return {
      source: this.source,
      flagText: this.flagText,
      flags: this.flags,
      root,
      groupCount: this.groupTotal,
      wordSet: this.wordSet,
      maxChar: this.maxChar,
    };
  }

  /** `\1` and `\k<name>` may refer to groups further right, so groups are counted up front. */
  private scanGroups(): number {
    let count = 0;
    let inClass = false;
    for (let i = 0; i < this.source.length; i++) {
      const char = this.source[i];
      if (char === '\\') i++;
      else if (char === '[') inClass = true;
      else if (char === ']') inClass = false;
      else if (char === '(' && !inClass) {
        const name = /^\(\?<([^=!][^>]*)>/.exec(this.source.slice(i))?.[1];
        if (name === undefined && this.source[i + 1] === '?') continue;
        count++;
        if (name !== undefined) {
          this.groupsByName.set(name, [...(this.groupsByName.get(name) ?? []), count]);
        }
      }
    }
    return count;
  }

  private parseAlternatives(): Node {
    const start = this.position;
    const options = [this.parseSequence()];
    while (this.eat('|')) options.push(this.parseSequence());
    if (options.length === 1) return options[0]!;
    return { type: 'alt', options, span: this.spanFrom(start) };
  }

  private parseSequence(): Node {
    const start = this.position;
    const items: Node[] = [];
    while (this.position < this.source.length && !this.at('|') && !this.at(')')) {
      items.push(this.parseTerm());
    }
    if (items.length === 1) return items[0]!;
    const span = this.spanFrom(start);
    return items.length === 0 ? { type: 'empty', span } : { type: 'seq', items, span };
  }

  private parseTerm(): Node {
    const start = this.position;
    const firstGroup = this.groupsOpened + 1;
    const body = this.parseAtom();
    const quantifier = this.parseQuantifier();
    if (!quantifier) return body;

    const isAssertion = body.type === 'assert' || body.type === 'look';
    const isLegacyLookahead = body.type === 'look' && !body.behind && !this.flags.unicode;
    if (isAssertion && !isLegacyLookahead) this.fail('Nothing to repeat', start);

    const greedy = !this.eat('?');
    const groups: Range = [firstGroup, this.groupsOpened + 1];
    return { type: 'repeat', ...quantifier, greedy, body, groups, span: this.spanFrom(start) };
  }

  private parseQuantifier(): { min: number; max: number } | null {
    if (this.eat('*')) return { min: 0, max: Infinity };
    if (this.eat('+')) return { min: 1, max: Infinity };
    if (this.eat('?')) return { min: 0, max: 1 };
    const start = this.position;
    const braces = this.eatPattern(QUANTIFIER_BRACES);
    if (!braces) {
      if (this.flags.unicode && this.at('{')) this.fail('Incomplete quantifier');
      return null;
    }
    const min = Number(braces[1]);
    const max = braces[2] === undefined ? min : braces[3] === '' ? Infinity : Number(braces[3]);
    if (min > max) this.fail('Numbers out of order in {} quantifier', start);
    return { min, max };
  }

  private parseAtom(): Node {
    const start = this.position;
    const char = this.source[start]!;
    switch (char) {
      case '^': return this.assertion('start');
      case '$': return this.assertion('end');
      case '(': return this.parseGroup();
      case '[': return this.parseClass();
      case '\\': return this.parseEscape();
      case '.': {
        this.position++;
        const set = this.flags.dotAll ? [] : LINE_TERMINATOR;
        return { type: 'char', set: complement(set, this.maxChar), span: this.spanFrom(start) };
      }
      case '*': case '+': case '?':
        return this.fail('Nothing to repeat');
      case '{': case '}': case ']':
        if (this.flags.unicode) return this.fail(`Lone "${char}"`);
        if (this.eatPattern(QUANTIFIER_BRACES)) return this.fail('Nothing to repeat', start);
    }
    return this.literal(this.nextChar(), start);
  }

  private assertion(kind: 'start' | 'end'): Node {
    const start = this.position++;
    return { type: 'assert', kind, span: this.spanFrom(start) };
  }

  private literal(char: number, start: number): Node {
    return { type: 'char', set: this.fold(single(char)), span: this.spanFrom(start) };
  }

  private parseGroup(): Node {
    const start = this.position;
    const look = this.eatPattern(/\(\?(<?)([=!])/y);
    if (look) {
      const body = this.parseGroupBody(start);
      const behind = look[1] === '<';
      return { type: 'look', behind, negate: look[2] === '!', body, span: this.spanFrom(start) };
    }
    if (this.eatPattern(/\(\?:/y)) {
      const body = this.parseGroupBody(start);
      return { type: 'group', index: null, name: null, body, span: this.spanFrom(start) };
    }
    const named = this.eatPattern(/\(\?<([^>]+)>/y);
    if (!named) {
      this.position++;
      if (this.at('?')) this.fail('This kind of group is not supported', start);
    }
    const index = ++this.groupsOpened;
    const body = this.parseGroupBody(start);
    return { type: 'group', index, name: named?.[1] ?? null, body, span: this.spanFrom(start) };
  }

  private parseGroupBody(start: number): Node {
    const body = this.parseAlternatives();
    if (!this.eat(')')) this.fail('Unterminated group', start);
    return body;
  }

  private parseEscape(): Node {
    const start = this.position;
    if (this.eat('\\b')) return { type: 'assert', kind: 'word', span: this.spanFrom(start) };
    if (this.eat('\\B')) return { type: 'assert', kind: 'notWord', span: this.spanFrom(start) };

    if (this.flags.unicode || this.groupsByName.size > 0) {
      const named = this.eatPattern(/\\k<([^>]+)>/y);
      if (named) {
        const groups = this.groupsByName.get(named[1]!);
        if (!groups) return this.fail(`There is no group named "${named[1]}"`, start);
        return { type: 'backref', groups, span: this.spanFrom(start) };
      }
      if (this.source.startsWith('\\k', start)) this.fail('Invalid named reference');
    }

    const numbered = this.eatPattern(/\\([1-9]\d*)/y);
    if (numbered) {
      const index = Number(numbered[1]);
      if (index <= this.groupTotal) {
        return { type: 'backref', groups: [index], span: this.spanFrom(start) };
      }
      if (this.flags.unicode) this.fail(`There is no group ${index}`, start);
      this.position = start; // A legacy octal escape such as \12, handled below.
    }

    const value = this.parseCharacterEscape(false);
    if (typeof value === 'number') return this.literal(value, start);
    return { type: 'char', set: this.fold(value), span: this.spanFrom(start) };
  }

  /** Reads an escape that stands for one character (returned as a number) or for a set. */
  private parseCharacterEscape(inClass: boolean): number | CharSet {
    const start = this.position;
    this.position++; // The backslash.
    if (this.position >= this.source.length) return this.fail('\\ at end of pattern', start);
    const letter = this.source[this.position]!;
    const { unicode } = this.flags;

    switch (letter) {
      case 'd': this.position++; return DIGIT;
      case 'D': this.position++; return complement(DIGIT, this.maxChar);
      case 's': this.position++; return SPACE;
      case 'S': this.position++; return complement(SPACE, this.maxChar);
      case 'w': this.position++; return this.wordSet;
      case 'W': this.position++; return complement(this.wordSet, this.maxChar);
    }
    if (letter in CONTROL_ESCAPES) {
      this.position++;
      return CONTROL_ESCAPES[letter]!;
    }
    if (inClass && this.eat('b')) return 8;

    if (letter === 'c') {
      const control = this.eatPattern(inClass && !unicode ? /c([A-Za-z0-9_])/y : /c([A-Za-z])/y);
      if (control) return control[1]!.charCodeAt(0) % 32;
      if (unicode) this.fail('Invalid control escape', start);
      return 0x5c; // Legacy: the backslash is a literal, and the "c" is read next.
    }

    const hex = this.eatPattern(/x([0-9a-fA-F]{2})/y);
    if (hex) return parseInt(hex[1]!, 16);

    if (unicode) {
      const property = this.eatPattern(/([pP])\{([^}]+)\}/y);
      if (property) return this.property(property[2]!, property[1] === 'P', start);
      const point = this.eatPattern(/u\{([0-9a-fA-F]+)\}/y);
      if (point) {
        const value = parseInt(point[1]!, 16);
        return value <= MAX_CODE_POINT ? value : this.fail('Code point out of range', start);
      }
      const pair = this.eatPattern(/u([dD][89abAB][0-9a-fA-F]{2})\\u([dD][c-fC-F][0-9a-fA-F]{2})/y);
      if (pair) {
        const units = [parseInt(pair[1]!, 16), parseInt(pair[2]!, 16)];
        return String.fromCharCode(...units).codePointAt(0)!;
      }
    }
    const unit = this.eatPattern(/u([0-9a-fA-F]{4})/y);
    if (unit) return parseInt(unit[1]!, 16);

    if (unicode) {
      if (this.eatPattern(/0(?!\d)/y)) return 0;
      const isSyntax = '^$\\.*+?()[]{}|/'.includes(letter) || (inClass && letter === '-');
      if (!isSyntax) this.fail('Invalid escape', start);
    } else {
      const octal = this.eatPattern(/[0-3][0-7]{0,2}|[4-7][0-7]?/y);
      if (octal) return parseInt(octal[0], 8);
    }
    return this.nextChar();
  }

  private property(name: string, negate: boolean, start: number): CharSet {
    let set: CharSet;
    try {
      set = unicodeProperty(name);
    } catch {
      return this.fail(`Unknown Unicode property "${name}"`, start);
    }
    return negate ? complement(set, this.maxChar) : set;
  }

  private parseClass(): Node {
    const start = this.position++;
    const negate = this.eat('^');
    const sets: CharSet[] = [];
    while (!this.eat(']')) {
      if (this.position >= this.source.length) this.fail('Unterminated character class', start);
      const itemStart = this.position;
      const low = this.parseClassItem();
      const isRange = this.at('-') && this.position + 1 < this.source.length
        && this.source[this.position + 1] !== ']';
      if (!isRange) {
        sets.push(asSet(low));
        continue;
      }
      this.position++; // The dash.
      const high = this.parseClassItem();
      if (typeof low === 'number' && typeof high === 'number') {
        if (low > high) this.fail('Range out of order in character class', itemStart);
        sets.push([[low, high]]);
      } else if (this.flags.unicode) {
        this.fail('Invalid character class', itemStart);
      } else {
        sets.push(asSet(low), single(0x2d), asSet(high)); // Legacy: [\w-.] has a literal dash.
      }
    }
    // Case folding comes before negation, so /[^a]/i rejects both "a" and "A".
    const set = this.fold(fromRanges(sets.flat()));
    return {
      type: 'char',
      set: negate ? complement(set, this.maxChar) : set,
      span: this.spanFrom(start),
    };
  }

  private parseClassItem(): number | CharSet {
    return this.at('\\') ? this.parseCharacterEscape(true) : this.nextChar();
  }

  private fold(set: CharSet): CharSet {
    return this.flags.ignoreCase ? closeOverCase(set, this.flags.unicode) : set;
  }

  private nextChar(): number {
    if (this.position >= this.source.length) this.fail('Unexpected end of pattern');
    const char = this.flags.unicode
      ? this.source.codePointAt(this.position)!
      : this.source.charCodeAt(this.position);
    this.position += char > MAX_CODE_UNIT ? 2 : 1;
    return char;
  }

  private at(text: string): boolean {
    return this.source.startsWith(text, this.position);
  }

  private eat(text: string): boolean {
    if (!this.at(text)) return false;
    this.position += text.length;
    return true;
  }

  /** Consumes a small token. Every pattern passed here is sticky and free of backtracking. */
  private eatPattern(pattern: RegExp): RegExpExecArray | null {
    pattern.lastIndex = this.position;
    const match = pattern.exec(this.source);
    if (match) this.position = pattern.lastIndex;
    return match;
  }

  private spanFrom(start: number): Span {
    return { start, end: this.position };
  }

  private fail(message: string, position = this.position): never {
    throw new RegexSyntaxError(message, position);
  }
}

const asSet = (item: number | CharSet): CharSet => (typeof item === 'number' ? single(item) : item);
