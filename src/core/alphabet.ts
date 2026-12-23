import { type CharSet, type Range, contains } from './charset.ts';

/** Characters worth showing to a person, best first. */
const READABLE = 'a0 xb1-_./@"=!,:;';
/** Characters that are likely to break a match, best first. */
const BREAKING = '!\n#~\x00';

/**
 * Splits all characters into classes the pattern cannot tell apart.
 *
 * `/[a-z]+\d/` only distinguishes letters, digits and everything else, so three classes stand
 * in for 65,536 characters. Sets then become bit masks and intersecting two is a single `&`.
 */
export class Alphabet {
  readonly classCount: number;
  /** For each input set, the classes it contains. */
  readonly masks: bigint[];
  private readonly classes: Range[][];

  constructor(sets: readonly CharSet[], maxChar: number) {
    const distinct = [...new Set(sets)];

    // Sweep over the character line, tracking which sets are "open". Every stretch between
    // two boundaries belongs to the class identified by the sets open there.
    const boundaries = new Map<number, bigint>();
    distinct.forEach((set, i) => {
      const bit = 1n << BigInt(i);
      for (const [low, high] of set) {
        boundaries.set(low, (boundaries.get(low) ?? 0n) ^ bit);
        boundaries.set(high + 1, (boundaries.get(high + 1) ?? 0n) ^ bit);
      }
    });

    const bySignature = new Map<bigint, Range[]>();
    let open = 0n;
    let from = 0;
    const close = (to: number) => {
      if (to <= from) return;
      const ranges = bySignature.get(open);
      if (ranges) ranges.push([from, to - 1]);
      else bySignature.set(open, [[from, to - 1]]);
    };
    for (const [at, toggled] of [...boundaries].sort((a, b) => a[0] - b[0])) {
      close(at);
      open ^= toggled;
      from = at;
    }
    close(maxChar + 1);

    const signatures = [...bySignature.keys()];
    this.classes = [...bySignature.values()];
    this.classCount = this.classes.length;
    const maskBySet = new Map(distinct.map((set, i) => {
      let mask = 0n;
      signatures.forEach((signature, c) => {
        if (signature & (1n << BigInt(i))) mask |= 1n << BigInt(c);
      });
      return [set, mask];
    }));
    this.masks = sets.map((set) => maskBySet.get(set)!);
  }

  maskOf(char: number): bigint {
    return 1n << BigInt(this.classes.findIndex((ranges) => contains(ranges, char)));
  }

  /** The most readable character that is in the mask. */
  pick(mask: bigint): number {
    const candidates = this.classes.filter((_, c) => mask & (1n << BigInt(c)));
    return pickFrom(candidates, READABLE);
  }

  /**
   * A character from the class that the fewest of the original sets contain. In a slow input it
   * is less likely than a common one to complete a match by accident.
   */
  pickRare(mask: bigint): number {
    const popularity = this.classes.map((_, c) => {
      const bit = 1n << BigInt(c);
      return mask & bit ? this.masks.filter((set) => set & bit).length : Infinity;
    });
    const rarest = Math.min(...popularity);
    return pickFrom(this.classes.filter((_, c) => popularity[c] === rarest), READABLE);
  }

  /** One character from every class, those most likely to end a match first. */
  breakers(): number[] {
    const picks = this.classes.map((ranges) => pickFrom([ranges], BREAKING));
    const rank = (char: number) => {
      const index = BREAKING.indexOf(String.fromCodePoint(char));
      return index < 0 ? BREAKING.length : index;
    };
    return picks.sort((a, b) => rank(a) - rank(b));
  }
}

function pickFrom(classes: readonly Range[][], preferred: string): number {
  const has = (char: number) => classes.some((ranges) => contains(ranges, char));
  for (const char of preferred) if (has(char.charCodeAt(0))) return char.charCodeAt(0);
  for (let char = 0x21; char < 0x7f; char++) if (has(char)) return char;
  const lows = classes.flat().map(([low]) => low);
  return lows.find((low) => low >= 0xa0) ?? lows[0]!;
}
