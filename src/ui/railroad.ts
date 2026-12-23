import type { Node, Regex, RepeatNode, Span } from '../core/parser.ts';
import { svg } from './dom.ts';

/** A laid out piece of the diagram. The track enters and leaves at height 0. */
interface Piece {
  width: number;
  /** Space needed above and below the track. */
  up: number;
  down: number;
  draw(x: number, y: number): SVGElement[];
}

const CHAR_WIDTH = 8.4;
const BOX_HEIGHT = 30;
const GAP = 14;
const BRANCH = 24;
const ROW_GAP = 12;
const LOOP_HEIGHT = 18;
const MARGIN = 16;
const MAX_LABEL = 28;

/** Draws the pattern as a railroad diagram, with the competing parts in red. */
export function drawRailroad(regex: Regex, rivals: readonly (Span | null)[]): SVGElement {
  const isRival = (node: Node) => rivals.some((span) => span?.start === node.span.start && span.end === node.span.end);
  const holdsRival = (node: Node) =>
    rivals.some((span) => span && span.start >= node.span.start && span.end <= node.span.end);

  const track = (d: string, hot = false) => svg('path', { d, class: hot ? 'track hot' : 'track' });

  function box(label: string, kind: string): Piece {
    const text = label.length > MAX_LABEL ? `${label.slice(0, MAX_LABEL - 1)}…` : label;
    const width = [...text].length * CHAR_WIDTH + 24;
    return {
      width,
      up: BOX_HEIGHT / 2,
      down: BOX_HEIGHT / 2,
      draw: (x, y) => [
        svg('rect', { x, y: y - BOX_HEIGHT / 2, width, height: BOX_HEIGHT, rx: kind === 'assert' ? 0 : 6, class: `box ${kind}` }),
        svg('text', { x: x + width / 2, y: y + 5, class: `label ${kind}` }, text),
      ],
    };
  }

  function sequence(pieces: Piece[]): Piece {
    if (pieces.length === 0) {
      return { width: GAP, up: 0, down: 0, draw: (x, y) => [track(`M${x} ${y}h${GAP}`)] };
    }
    return {
      width: pieces.reduce((sum, piece) => sum + piece.width, GAP * (pieces.length - 1)),
      up: Math.max(...pieces.map((piece) => piece.up)),
      down: Math.max(...pieces.map((piece) => piece.down)),
      draw: (x, y) => pieces.flatMap((piece, i) => {
        const parts = piece.draw(x, y);
        x += piece.width;
        if (i < pieces.length - 1) parts.push(track(`M${x} ${y}h${GAP}`));
        x += GAP;
        return parts;
      }),
    };
  }

  function choice(options: Piece[]): Piece {
    const inner = Math.max(...options.map((option) => option.width));
    const width = inner + 2 * BRANCH;
    const offsets = [0];
    for (let i = 1; i < options.length; i++) {
      offsets.push(offsets[i - 1]! + options[i - 1]!.down + ROW_GAP + options[i]!.up);
    }
    return {
      width,
      up: options[0]!.up,
      down: offsets.at(-1)! + options.at(-1)!.down,
      draw: (x, y) => options.flatMap((option, i) => {
        const row = y + offsets[i]!;
        const end = x + BRANCH + option.width;
        return [
          track(curve(x, y, x + BRANCH, row)),
          ...option.draw(x + BRANCH, row),
          track(`M${end} ${row}H${x + BRANCH + inner}`),
          track(curve(x + BRANCH + inner, row, x + width, y)),
        ];
      }),
    };
  }

  function repeat(node: RepeatNode): Piece {
    const body = layout(node.body);
    const hot = holdsRival(node);
    const loops = node.max > 1;
    const skips = node.min === 0;
    const counted = !(node.max === Infinity && node.min <= 1) && node.max !== 1;
    const label = counted ? countLabel(node) : '';
    const width = Math.max(body.width, label.length * CHAR_WIDTH) + 2 * BRANCH;
    const up = body.up + (skips ? LOOP_HEIGHT : 0);
    const down = body.down + (loops ? LOOP_HEIGHT + (label ? 16 : 0) : 0);
    return {
      width,
      up,
      down,
      draw: (x, y) => {
        const start = x + BRANCH;
        const end = x + width - BRANCH;
        const parts = [
          track(`M${x} ${y}H${start}`),
          ...body.draw(start, y),
          track(`M${start + body.width} ${y}H${x + width}`),
        ];
        if (skips) {
          const top = y - body.up - LOOP_HEIGHT + 6;
          parts.push(track(`${curve(x, y, start, top)}H${end}${curve(end, top, x + width, y).replace('M', 'L')}`));
        }
        if (loops) {
          const bottom = y + body.down + LOOP_HEIGHT - 6;
          const r = 10;
          parts.push(track(
            `M${end} ${y}q${r} 0 ${r} ${r}V${bottom - r}q0 ${r} ${-r} ${r}H${start}q${-r} 0 ${-r} ${-r}V${y + r}q0 ${-r} ${r} ${-r}`, hot));
          const middle = (start + end) / 2;
          parts.push(svg('path', { d: `M${middle + 4} ${bottom - 5}l-8 5l8 5z`, class: hot ? 'arrow hot' : 'arrow' }));
          if (label) parts.push(svg('text', { x: middle, y: bottom + 18, class: 'count' }, label));
        }
        return parts;
      },
    };
  }

  function framed(title: string, body: Piece): Piece {
    const width = Math.max(body.width + 2 * GAP, title.length * 7 + 2 * GAP);
    const up = body.up + 26;
    const down = body.down + 10;
    return {
      width,
      up,
      down,
      draw: (x, y) => [
        svg('rect', { x, y: y - up, width, height: up + down, rx: 6, class: 'frame' }),
        svg('text', { x: x + GAP, y: y - up + 17, class: 'title' }, title),
        track(`M${x} ${y}h${GAP}`),
        ...body.draw(x + GAP, y),
        track(`M${x + GAP + body.width} ${y}H${x + width}`),
      ],
    };
  }

  function layout(node: Node): Piece {
    switch (node.type) {
      case 'empty': return sequence([]);
      case 'char': return box(regex.source.slice(node.span.start, node.span.end).replaceAll(' ', '␣'), isRival(node) ? 'hot' : 'char');
      case 'seq': return sequence(node.items.map(layout));
      case 'alt': return choice(node.options.map(layout));
      case 'group': return layout(node.body);
      case 'repeat': return repeat(node);
      case 'assert': return box({ start: 'start', end: 'end', word: 'word edge', notWord: 'not word edge' }[node.kind], 'assert');
      case 'backref': return box(`same as group ${node.groups.join(' or ')}`, 'assert');
      case 'look': {
        const title = `${node.negate ? 'not ' : ''}${node.behind ? 'preceded by' : 'followed by'}`;
        return framed(title, layout(node.body));
      }
    }
  }

  const whole = layout(regex.root);
  const width = whole.width + 2 * (MARGIN + GAP);
  const height = whole.up + whole.down + 2 * MARGIN;
  const y = MARGIN + whole.up;
  const end = MARGIN + GAP + whole.width;
  return svg('svg', { width, height, viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': `Railroad diagram of ${regex.source}` },
    track(`M${MARGIN} ${y}h${GAP}`),
    ...whole.draw(MARGIN + GAP, y),
    track(`M${end} ${y}h${GAP}`),
    svg('circle', { cx: MARGIN, cy: y, r: 5, class: 'stop' }),
    svg('circle', { cx: end + GAP, cy: y, r: 5, class: 'stop' }));
}

function curve(fromX: number, fromY: number, toX: number, toY: number): string {
  const middle = (fromX + toX) / 2;
  return `M${fromX} ${fromY}C${middle} ${fromY} ${middle} ${toY} ${toX} ${toY}`;
}

function countLabel({ min, max }: RepeatNode): string {
  if (max === Infinity) return `${min} or more`;
  return min === max ? `${min} times` : `${min} to ${max} times`;
}
