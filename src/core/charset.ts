/**
 * Sets of characters, stored as sorted, disjoint, inclusive ranges.
 *
 * Without the `u` flag a "character" is a UTF-16 code unit; with it, a code point.
 */
export type Range = readonly [low: number, high: number];
export type CharSet = readonly Range[];

export const MAX_CODE_UNIT = 0xffff;
export const MAX_CODE_POINT = 0x10ffff;

export function fromRanges(ranges: Iterable<Range>): CharSet {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const [low, high] of sorted) {
    const last = merged.at(-1);
    if (last && low <= last[1] + 1) last[1] = Math.max(last[1], high);
    else merged.push([low, high]);
  }
  return merged;
}

export const single = (char: number): CharSet => [[char, char]];

export const union = (...sets: CharSet[]): CharSet => fromRanges(sets.flat());

export function complement(set: CharSet, max: number): CharSet {
  const result: Range[] = [];
  let next = 0;
  for (const [low, high] of set) {
    if (low > next) result.push([next, low - 1]);
    next = high + 1;
  }
  if (next <= max) result.push([next, max]);
  return result;
}

export function contains(set: CharSet, char: number): boolean {
  let low = 0;
  let high = set.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const range = set[middle]!;
    if (char < range[0]) high = middle - 1;
    else if (char > range[1]) low = middle + 1;
    else return true;
  }
  return false;
}

export const DIGIT: CharSet = [[0x30, 0x39]];
export const WORD: CharSet = fromRanges([[0x30, 0x39], [0x41, 0x5a], [0x5f, 0x5f], [0x61, 0x7a]]);
export const LINE_TERMINATOR: CharSet = fromRanges([[0x0a, 0x0a], [0x0d, 0x0d], [0x2028, 0x2029]]);
export const SPACE: CharSet = fromRanges([
  [0x09, 0x0d], [0x20, 0x20], [0xa0, 0xa0], [0x1680, 0x1680], [0x2000, 0x200a],
  [0x2028, 0x2029], [0x202f, 0x202f], [0x205f, 0x205f], [0x3000, 0x3000], [0xfeff, 0xfeff],
]);

/** Pairs that Unicode folds together although neither is the other's upper or lower case. */
const EXTRA_FOLDS = new Map([[0x1fd3, 0x0390], [0x1fe3, 0x03b0], [0xfb05, 0xfb06]]);

/** The spec's `Canonicalize`: two characters match under the `i` flag if this maps them together. */
export function canonicalize(char: number, unicode: boolean): number {
  if (!unicode) {
    const upper = String.fromCharCode(char).toUpperCase();
    if (upper.length !== 1) return char;
    const code = upper.charCodeAt(0);
    // The spec never lets a non-ASCII character fold onto an ASCII one.
    return char >= 128 && code < 128 ? char : code;
  }
  // Simple case folding is not exposed by JavaScript, but "upper then lower" reproduces it,
  // apart from the dotless i, which only folds in Turkic locales, and three odd pairs.
  if (char === 0x131) return char;
  if (EXTRA_FOLDS.has(char)) return EXTRA_FOLDS.get(char)!;
  const upper = singleCodePoint(String.fromCodePoint(char).toUpperCase()) ?? char;
  return singleCodePoint(String.fromCodePoint(upper).toLowerCase()) ?? char;
}

function singleCodePoint(text: string): number | undefined {
  const code = text.codePointAt(0)!;
  return text.length === (code > MAX_CODE_UNIT ? 2 : 1) ? code : undefined;
}

/** For each character with a case variant, all the characters it equals under the `i` flag. */
type CaseClasses = Map<number, number[]>;
const caseClassesByMode = new Map<boolean, CaseClasses>();

function getCaseClasses(unicode: boolean): CaseClasses {
  let classes = caseClassesByMode.get(unicode);
  if (!classes) {
    const byCanonical = new Map<number, number[]>();
    // No character above the supplementary multilingual plane has a case.
    const max = unicode ? 0x1ffff : MAX_CODE_UNIT;
    for (let char = 0; char <= max; char++) {
      const canonical = canonicalize(char, unicode);
      const members = byCanonical.get(canonical);
      if (members) members.push(char);
      else byCanonical.set(canonical, [char]);
    }
    classes = new Map();
    for (const members of byCanonical.values()) {
      if (members.length > 1) for (const char of members) classes.set(char, members);
    }
    caseClassesByMode.set(unicode, classes);
  }
  return classes;
}

/** Adds every character that the `i` flag makes equal to a member of the set. */
export function closeOverCase(set: CharSet, unicode: boolean): CharSet {
  const classes = getCaseClasses(unicode);
  const size = set.reduce((sum, [low, high]) => sum + high - low + 1, 0);
  const extra: Range[] = [];
  const add = (char: number) => {
    for (const member of classes.get(char) ?? []) {
      if (!contains(set, member)) extra.push([member, member]);
    }
  };
  // Walk whichever is smaller: the set, or the characters that have a case.
  if (size < classes.size) {
    for (const [low, high] of set) for (let char = low; char <= high; char++) add(char);
  } else {
    for (const char of classes.keys()) if (contains(set, char)) add(char);
  }
  return union(set, extra);
}

const propertyCache = new Map<string, CharSet>();

/**
 * The members of a Unicode property such as `Script=Greek`.
 *
 * The Unicode tables are data, not logic, and the host already ships them, so this asks the
 * host's own regex engine about each code point rather than bundling a copy.
 */
export function unicodeProperty(property: string): CharSet {
  let set = propertyCache.get(property);
  if (!set) {
    const pattern = new RegExp(`^\\p{${property}}$`, 'u');
    const ranges: Range[] = [];
    let start = -1;
    for (let char = 0; char <= MAX_CODE_POINT + 1; char++) {
      const member = char <= MAX_CODE_POINT && pattern.test(String.fromCodePoint(char));
      if (member && start < 0) start = char;
      if (!member && start >= 0) {
        ranges.push([start, char - 1]);
        start = -1;
      }
    }
    set = ranges;
    propertyCache.set(property, set);
  }
  return set;
}
