import { type CharSet, canonicalize, contains } from './charset.ts';
import type { Node, Regex } from './parser.ts';

/**
 * A backtracking matcher with the same semantics as a browser's regex engine, except that it
 * can count its steps, stop at a budget, and record every position it visits.
 *
 * The pattern is compiled to a small instruction set and run with an explicit stack, so deep
 * backtracking cannot overflow the JavaScript call stack.
 */
type Instruction =
  | { op: 'char'; set: CharSet; ascii: Uint8Array; back: boolean }
  | { op: 'split'; other: number }
  | { op: 'jump'; to: number }
  | { op: 'save'; register: number }
  | { op: 'loopInit'; loop: Loop }
  | { op: 'loopHead'; loop: Loop }
  | { op: 'loopEnter'; loop: Loop }
  | { op: 'loopEnd'; loop: Loop }
  | { op: 'assert'; kind: 'start' | 'end' | 'word' | 'notWord' }
  | { op: 'look'; negate: boolean; after: number }
  | { op: 'backref'; groups: number[]; back: boolean }
  | { op: 'accept' };

interface Loop {
  min: number;
  max: number;
  greedy: boolean;
  /** Register holding how many iterations have started. */
  count: number;
  /** Register holding where the current iteration started. */
  origin: number;
  /** Capture registers to clear on each iteration, as [first, afterLast). */
  clear: readonly [number, number];
  head: number;
  exit: number;
}

export interface Program {
  regex: Regex;
  code: Instruction[];
  registerCount: number;
  /** True if a match can only start at the first character, so other starts are not tried. */
  anchored: boolean;
}

export interface MatchResult {
  status: 'match' | 'fail' | 'limit';
  /** Instructions executed: a machine-independent measure of how long the match takes. */
  steps: number;
  /** Start and end offset of each group, group 0 being the whole match; -1 when unset. */
  captures: number[];
}

export interface MatchOptions {
  maxSteps?: number;
  /** Called every time the engine compares an input character, in order. */
  onRead?: (position: number, matched: boolean) => void;
}

const UNSET = -1;
const LIMIT = -2;

export function compile(regex: Regex): Program {
  const code: Instruction[] = [];
  let registerCount = 2 * (regex.groupCount + 1);

  const emit = (instruction: Instruction): number => code.push(instruction) - 1;

  function visit(node: Node, back: boolean): void {
    switch (node.type) {
      case 'empty':
        return;
      case 'char':
        emit({ op: 'char', set: node.set, ascii: asciiTable(node.set), back });
        return;
      case 'seq':
        // A lookbehind matches right to left, so its terms run in reverse order.
        for (const item of back ? node.items.toReversed() : node.items) visit(item, back);
        return;
      case 'alt': {
        const exits: number[] = [];
        node.options.forEach((option, i) => {
          if (i === node.options.length - 1) return visit(option, back);
          const split = emit({ op: 'split', other: 0 });
          visit(option, back);
          exits.push(emit({ op: 'jump', to: 0 }));
          code[split] = { op: 'split', other: code.length };
        });
        for (const exit of exits) code[exit] = { op: 'jump', to: code.length };
        return;
      }
      case 'group': {
        if (node.index === null) return visit(node.body, back);
        const [open, close] = back ? [1, 0] : [0, 1];
        emit({ op: 'save', register: 2 * node.index + open });
        visit(node.body, back);
        emit({ op: 'save', register: 2 * node.index + close });
        return;
      }
      case 'repeat': {
        const loop: Loop = {
          min: node.min,
          max: node.max,
          greedy: node.greedy,
          count: registerCount++,
          origin: registerCount++,
          clear: [2 * node.groups[0], 2 * node.groups[1]],
          head: 0,
          exit: 0,
        };
        emit({ op: 'loopInit', loop });
        loop.head = emit({ op: 'loopHead', loop });
        emit({ op: 'loopEnter', loop });
        visit(node.body, back);
        emit({ op: 'loopEnd', loop });
        loop.exit = code.length;
        return;
      }
      case 'assert':
        emit({ op: 'assert', kind: node.kind });
        return;
      case 'look': {
        const look = emit({ op: 'look', negate: node.negate, after: 0 });
        visit(node.body, node.behind);
        emit({ op: 'accept' });
        code[look] = { op: 'look', negate: node.negate, after: code.length };
        return;
      }
      case 'backref':
        emit({ op: 'backref', groups: node.groups, back });
        return;
      default:
        node satisfies never;
    }
  }

  visit(regex.root, false);
  emit({ op: 'accept' });
  return { regex, code, registerCount, anchored: isAnchored(regex) };
}

function asciiTable(set: CharSet): Uint8Array {
  return Uint8Array.from({ length: 128 }, (_, char) => (contains(set, char) ? 1 : 0));
}

/** Whether every match has to begin at the start of the input. */
export function isAnchored(regex: Regex): boolean {
  const { sticky, multiline } = regex.flags;
  const anchored = (node: Node): boolean => {
    switch (node.type) {
      case 'assert': return node.kind === 'start' && !multiline;
      case 'group': return anchored(node.body);
      case 'alt': return node.options.every(anchored);
      case 'seq': return anchored(node.items.find((item) => item.type !== 'look') ?? node.items[0]!);
      case 'repeat': return node.min > 0 && anchored(node.body);
      default: return false;
    }
  };
  return sticky || anchored(regex.root);
}

/** Splits text into the characters the regex sees: code points with `u`, else code units. */
export function toChars(text: string, unicode: boolean): number[] {
  if (unicode) return Array.from(text, (char) => char.codePointAt(0)!);
  return Array.from({ length: text.length }, (_, i) => text.charCodeAt(i));
}

export function search(program: Program, input: readonly number[], options: MatchOptions = {}): MatchResult {
  return new Matcher(program, input, options).search();
}

/**
 * Counts every distinct route by which the pattern can match a prefix of the input starting at
 * its first character. The tests use it to check the automaton against the real semantics.
 */
export function countRoutes(program: Program, input: readonly number[]): Map<number, number> {
  return new Matcher(program, input, {}).countRoutes();
}

class Matcher {
  private readonly program: Program;
  private readonly input: readonly number[];
  private readonly code: Instruction[];
  private readonly registers: Int32Array;
  private readonly maxSteps: number;
  private readonly onRead: MatchOptions['onRead'];
  private steps = 0;

  // Choice points: where to resume, at which position, and how much of the trail to keep.
  private readonly choices: number[] = [];
  // Undo log for registers, as (register, previous value) pairs.
  private readonly trail: number[] = [];

  constructor(program: Program, input: readonly number[], options: MatchOptions) {
    this.program = program;
    this.input = input;
    this.code = program.code;
    this.registers = new Int32Array(program.registerCount).fill(UNSET);
    this.maxSteps = options.maxSteps ?? Infinity;
    this.onRead = options.onRead;
  }

  search(): MatchResult {
    const lastStart = this.program.anchored ? 0 : this.input.length;
    for (let start = 0; start <= lastStart; start++) {
      const end = this.run(0, start);
      if (end === LIMIT) return { status: 'limit', steps: this.steps, captures: [] };
      if (end === UNSET) {
        this.undoTo(0);
        continue;
      }
      const groups = this.registers.slice(2, 2 * (this.program.regex.groupCount + 1));
      return { status: 'match', steps: this.steps, captures: [start, end, ...groups] };
    }
    return { status: 'fail', steps: this.steps, captures: [] };
  }

  countRoutes(): Map<number, number> {
    const routes = new Map<number, number>();
    this.run(0, 0, (end) => routes.set(end, (routes.get(end) ?? 0) + 1));
    return routes;
  }

  /**
   * Runs from one instruction until it accepts, and returns the end position or a sentinel.
   * With `onAccept`, every acceptance is reported and then treated as a failure, which makes
   * the engine explore all routes.
   */
  private run(startPc: number, startPosition: number, onAccept?: (end: number) => void): number {
    const { code, registers, input, choices } = this;
    const choiceBase = choices.length;
    let pc = startPc;
    let position = startPosition;

    for (;;) {
      if (++this.steps > this.maxSteps) return LIMIT;
      const instruction = code[pc]!;
      let ok = true;

      switch (instruction.op) {
        case 'char': {
          const at = instruction.back ? position - 1 : position;
          const char = input[at];
          ok = char !== undefined
            && (char < 128 ? instruction.ascii[char] === 1 : contains(instruction.set, char));
          this.onRead?.(at, ok);
          if (ok) position = instruction.back ? at : at + 1;
          pc++;
          break;
        }
        case 'split':
          this.choose(instruction.other, position);
          pc++;
          break;
        case 'jump':
          pc = instruction.to;
          break;
        case 'save':
          this.set(instruction.register, position);
          pc++;
          break;
        case 'loopInit':
          this.set(instruction.loop.count, 0);
          pc++;
          break;
        case 'loopHead': {
          const { min, max, greedy, count, exit } = instruction.loop;
          const started = registers[count]!;
          if (started < min) pc++;
          else if (started >= max) pc = exit;
          else if (greedy) this.choose(exit, position), pc++;
          else this.choose(pc + 1, position), (pc = exit);
          break;
        }
        case 'loopEnter': {
          const { count, origin, clear } = instruction.loop;
          this.set(count, registers[count]! + 1);
          this.set(origin, position);
          for (let register = clear[0]; register < clear[1]; register++) this.set(register, UNSET);
          pc++;
          break;
        }
        case 'loopEnd': {
          // An optional iteration that consumed nothing is a dead end; without this rule
          // patterns such as (a*)* would loop forever.
          const { min, count, origin, head } = instruction.loop;
          ok = registers[count]! <= min || registers[origin] !== position;
          pc = head;
          break;
        }
        case 'assert':
          ok = this.assertHolds(instruction.kind, position);
          pc++;
          break;
        case 'backref': {
          const end = this.matchBackref(instruction.groups, position, instruction.back);
          ok = end !== UNSET;
          position = end;
          pc++;
          break;
        }
        case 'look': {
          const trailBefore = this.trail.length;
          const end = this.run(pc + 1, position);
          if (end === LIMIT) return LIMIT;
          ok = (end !== UNSET) !== instruction.negate;
          // Captures set inside a negative lookaround never escape it.
          if (instruction.negate) this.undoTo(trailBefore);
          pc = instruction.after;
          break;
        }
        case 'accept':
          if (!onAccept) {
            choices.length = choiceBase; // Lookarounds are atomic: forget their alternatives.
            return position;
          }
          onAccept(position);
          ok = false;
          break;
      }

      if (!ok) {
        if (choices.length === choiceBase) return UNSET;
        this.undoTo(choices.pop()!);
        position = choices.pop()!;
        pc = choices.pop()!;
      }
    }
  }

  private choose(pc: number, position: number): void {
    this.choices.push(pc, position, this.trail.length);
  }

  private set(register: number, value: number): void {
    this.trail.push(register, this.registers[register]!);
    this.registers[register] = value;
  }

  private undoTo(length: number): void {
    while (this.trail.length > length) {
      const previous = this.trail.pop()!;
      this.registers[this.trail.pop()!] = previous;
    }
  }

  private assertHolds(kind: 'start' | 'end' | 'word' | 'notWord', position: number): boolean {
    const { input } = this;
    const { flags, wordSet } = this.program.regex;
    const isNewline = (char: number) =>
      char === 0x0a || char === 0x0d || char === 0x2028 || char === 0x2029;
    if (kind === 'start') {
      return position === 0 || (flags.multiline && isNewline(input[position - 1]!));
    }
    if (kind === 'end') {
      return position === input.length || (flags.multiline && isNewline(input[position]!));
    }
    const before = position > 0 && contains(wordSet, input[position - 1]!);
    const after = position < input.length && contains(wordSet, input[position]!);
    return (before !== after) === (kind === 'word');
  }

  private matchBackref(groups: number[], position: number, back: boolean): number {
    const { registers, input } = this;
    const { ignoreCase, unicode } = this.program.regex.flags;
    const group = groups.find((g) => registers[2 * g] !== UNSET && registers[2 * g + 1] !== UNSET);
    if (group === undefined) return position; // An unset group matches the empty string.
    const start = registers[2 * group]!;
    const length = registers[2 * group + 1]! - start;
    const from = back ? position - length : position;
    if (from < 0 || from + length > input.length) return UNSET;
    for (let i = 0; i < length; i++) {
      const expected = input[start + i]!;
      const actual = input[from + i]!;
      if (expected === actual) continue;
      if (!ignoreCase || canonicalize(expected, unicode) !== canonicalize(actual, unicode)) return UNSET;
    }
    return back ? from : from + length;
  }
}
