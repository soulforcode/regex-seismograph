import type { Trace } from '../workers/analysis.worker.ts';
import { visible } from './explain.ts';

const PADDING = { top: 14, right: 14, bottom: 30, left: 38 };
const MIN_LABEL_HEIGHT = 13;
const ANIMATION_MS = 2400;

/**
 * Draws which character the engine looks at (vertical) over time (horizontal). Reading forward
 * leaves an ink line that climbs; every retreat is a red drop.
 */
export class Seismograph {
  private readonly canvas: HTMLCanvasElement;
  private readonly tooltip: HTMLElement;
  private trace: Trace | null = null;
  private frame = 0;
  private hovered: number | null = null;

  constructor(canvas: HTMLCanvasElement, tooltip: HTMLElement) {
    this.canvas = canvas;
    this.tooltip = tooltip;
    new ResizeObserver(() => this.finish()).observe(canvas);
    canvas.addEventListener('pointermove', (event) => this.hover(event));
    canvas.addEventListener('pointerleave', () => this.leave());
  }

  show(trace: Trace, animate: boolean): void {
    this.trace = trace;
    this.leave();
    if (animate) this.play();
    else this.finish();
  }

  play(): void {
    cancelAnimationFrame(this.frame);
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return this.draw(1);
    const start = performance.now();
    const step = (now: number) => {
      const progress = Math.min(1, (now - start) / ANIMATION_MS);
      this.draw(progress);
      if (progress < 1) this.frame = requestAnimationFrame(step);
    };
    this.frame = requestAnimationFrame(step);
  }

  /** Draws the whole trace at once, ending any animation. */
  private finish(): void {
    cancelAnimationFrame(this.frame);
    this.draw(1);
  }

  private layout() {
    const { clientWidth: width, clientHeight: height } = this.canvas;
    const { positions, input } = this.trace!;
    const plotWidth = width - PADDING.left - PADDING.right;
    const plotHeight = height - PADDING.top - PADDING.bottom;
    const rows = input.length + 1; // The engine also looks past the last character.
    return {
      width,
      height,
      plotWidth,
      rowHeight: plotHeight / rows,
      x: (read: number) => PADDING.left + (plotWidth * read) / Math.max(1, positions.length - 1),
      y: (position: number) => PADDING.top + plotHeight * (1 - (position + 0.5) / rows),
    };
  }

  private draw(progress: number): void {
    const { canvas, trace } = this;
    if (!trace || canvas.clientWidth === 0) return;
    const { width, height, rowHeight, x, y } = this.layout();
    const scale = devicePixelRatio;
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const context = canvas.getContext('2d')!;
    context.scale(scale, scale);
    const style = getComputedStyle(canvas);
    const color = (name: string) => style.getPropertyValue(name).trim();

    // Paper: one rule per input character, thinned out when they get too close.
    const every = Math.max(1, Math.ceil(MIN_LABEL_HEIGHT / rowHeight));
    context.strokeStyle = color('--rule');
    context.fillStyle = color('--muted');
    context.font = `12px ${style.fontFamily}`;
    context.textAlign = 'right';
    context.textBaseline = 'middle';
    context.lineWidth = 1;
    context.beginPath();
    for (let position = 0; position <= trace.input.length; position += every) {
      const at = Math.round(y(position)) + 0.5;
      context.moveTo(PADDING.left, at);
      context.lineTo(width - PADDING.right, at);
      const char = trace.input[position];
      const label = char === undefined ? 'end' : visible([char]);
      context.fillText(label.startsWith('U+') ? '·' : label, PADDING.left - 10, at);
    }
    context.stroke();
    context.textAlign = 'left';
    context.fillText('Time: one step per character read', PADDING.left, height - 10);

    const count = Math.max(1, Math.ceil(trace.positions.length * progress));
    context.lineWidth = trace.positions.length > 2500 ? 1 : 1.75;
    context.lineJoin = 'round';
    const stroke = (name: string, wanted: (delta: number) => boolean) => {
      context.strokeStyle = color(name);
      context.beginPath();
      for (let read = 1; read < count; read++) {
        const from = trace.positions[read - 1]!;
        const to = trace.positions[read]!;
        if (!wanted(to - from)) continue;
        context.moveTo(x(read - 1), y(from));
        context.lineTo(x(read), y(to));
      }
      context.stroke();
    };
    stroke('--danger', (delta) => delta < 0);
    stroke('--ink', (delta) => delta >= 0);

    // The needle.
    const tip = this.hovered ?? count - 1;
    const position = trace.positions[tip];
    if (position === undefined) return;
    if (this.hovered !== null) {
      context.strokeStyle = color('--muted');
      context.lineWidth = 1;
      context.beginPath();
      context.moveTo(x(tip), PADDING.top);
      context.lineTo(x(tip), height - PADDING.bottom);
      context.stroke();
    }
    context.fillStyle = color(trace.matched[tip] ? '--ink' : '--danger');
    context.strokeStyle = color('--paper');
    context.lineWidth = 2;
    context.beginPath();
    context.arc(x(tip), y(position), 5, 0, 2 * Math.PI);
    context.fill();
    context.stroke();
  }

  private hover(event: PointerEvent): void {
    const { trace } = this;
    if (!trace || trace.positions.length === 0) return;
    const { plotWidth, width, x, y } = this.layout();
    const fraction = (event.offsetX - PADDING.left) / plotWidth;
    const last = trace.positions.length - 1;
    const read = Math.min(last, Math.max(0, Math.round(fraction * last)));
    const position = trace.positions[read]!;
    const char = trace.input[position];
    this.hovered = read;
    this.finish();

    const what = char === undefined ? 'end of input' : `${visible([char])} at position ${position}`;
    this.tooltip.textContent = `Read ${(read + 1).toLocaleString('en')}: ${what}, ${trace.matched[read] ? 'matched' : 'no match'}`;
    this.tooltip.hidden = false;
    const half = this.tooltip.offsetWidth / 2;
    const left = Math.min(width - half, Math.max(half, x(read)));
    const above = y(position) - this.tooltip.offsetHeight - 12;
    this.tooltip.style.transform = `translate(${left - half}px, ${above < 0 ? y(position) + 12 : above}px)`;
  }

  private leave(): void {
    this.tooltip.hidden = true;
    if (this.hovered === null) return;
    this.hovered = null;
    this.finish();
  }
}
