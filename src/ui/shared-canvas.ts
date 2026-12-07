import type { DrawColor, DrawSegment } from '../types/portal';
import { ICONS } from './icons';

interface TimedSegment extends DrawSegment {
  createdAt: number;
}

const STROKE_TTL_MS = 8_000;
const FADE_WINDOW_MS = 2_500;
const DRAW_COLORS: { color: DrawColor; label: string }[] = [
  { color: '#ffffff', label: 'Branco' },
  { color: '#38bdf8', label: 'Azul' },
  { color: '#34d399', label: 'Verde' },
  { color: '#fbbf24', label: 'Âmbar' },
];

export class SharedCanvasOverlay {
  private readonly host: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly toolbar: HTMLElement;
  private readonly colorBtns = new Map<DrawColor, HTMLButtonElement>();
  private readonly onSendSegments: (segments: DrawSegment[]) => void;
  private readonly onActiveChange?: (active: boolean) => void;

  private active = false;
  private currentColor: DrawColor = '#ffffff';
  private strokes: TimedSegment[] = [];
  private pendingOutbox: DrawSegment[] = [];
  private flushTimer: number | null = null;
  private rafId: number | null = null;
  private activePointerId: number | null = null;
  private lastPoint: { x: number; y: number } | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private destroyed = false;

  private readonly onResize = () => {
    if ((this.active || this.strokes.length > 0) && this.syncCanvasSize()) {
      this.redrawNow();
    }
  };

  constructor(params: {
    host: HTMLElement;
    onSendSegments: (segments: DrawSegment[]) => void;
    onActiveChange?: (active: boolean) => void;
  }) {
    this.host = params.host;
    this.onSendSegments = params.onSendSegments;
    this.onActiveChange = params.onActiveChange;

    this.canvas = document.createElement('canvas');
    this.canvas.className = 'portal-draw-canvas';
    this.ctx = this.canvas.getContext('2d');

    this.toolbar = document.createElement('div');
    this.toolbar.className = 'portal-draw-toolbar';
    this.toolbar.hidden = true;

    const hint = document.createElement('span');
    hint.className = 'draw-toolbar-hint';
    hint.textContent = 'Desenhe na tela · apaga em 8s';
    this.toolbar.appendChild(hint);

    for (const item of DRAW_COLORS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'draw-color-btn';
      btn.style.setProperty('--swatch', item.color);
      btn.title = item.label;
      btn.setAttribute('aria-label', `Cor ${item.label}`);
      btn.addEventListener('click', () => this.selectColor(item.color));
      this.colorBtns.set(item.color, btn);
      this.toolbar.appendChild(btn);
    }
    this.selectColor('#ffffff');

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'draw-tool-btn';
    clearBtn.textContent = 'Limpar';
    clearBtn.addEventListener('click', () => this.clear());

    const doneBtn = document.createElement('button');
    doneBtn.type = 'button';
    doneBtn.className = 'draw-tool-btn is-primary';
    doneBtn.innerHTML = `${ICONS.close}<span>Concluir</span>`;
    doneBtn.addEventListener('click', () => this.setActive(false));

    this.toolbar.append(clearBtn, doneBtn);
    this.host.append(this.canvas, this.toolbar);

    this.canvas.width = 0;
    this.canvas.height = 0;
    window.addEventListener('resize', this.onResize);
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        if ((this.active || this.strokes.length > 0) && this.syncCanvasSize()) {
          this.redrawNow();
        }
      });
      this.resizeObserver.observe(this.host);
    }

    this.canvas.addEventListener('pointerdown', this.handlePointerDown);
    this.canvas.addEventListener('pointermove', this.handlePointerMove);
    this.canvas.addEventListener('pointerup', this.handlePointerEnd);
    this.canvas.addEventListener('pointercancel', this.handlePointerEnd);
  }

  isActive(): boolean {
    return this.active;
  }

  setActive(next: boolean): void {
    if (this.destroyed || this.active === next) {
      return;
    }
    this.active = next;
    this.canvas.classList.toggle('is-drawing', next);
    this.toolbar.hidden = !next;
    if (!next) {
      this.activePointerId = null;
      this.lastPoint = null;
      this.flushOutbox();
      if (this.strokes.length === 0) {
        releaseCanvasMemory(this.canvas);
      }
    } else {
      this.syncCanvasSize();
    }
    this.onActiveChange?.(next);
  }

  toggle(): boolean {
    this.setActive(!this.active);
    return this.active;
  }

  clear(): void {
    this.strokes = [];
    this.pendingOutbox = [];
    this.redrawNow();
    if (!this.active) {
      releaseCanvasMemory(this.canvas);
    }
  }

  addRemoteSegments(segments: DrawSegment[]): void {
    if (this.destroyed || segments.length === 0) {
      return;
    }
    const now = performance.now();
    for (const seg of segments) {
      this.strokes.push({
        ...seg,
        createdAt: now,
      });
    }
    if (this.strokes.length > 1500) {
      this.strokes = this.strokes.slice(-1500);
    }
    this.ensureRenderLoop();
  }

  destroy(): void {
    this.destroyed = true;
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.flushTimer !== null) {
      window.clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    window.removeEventListener('resize', this.onResize);
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.canvas.removeEventListener('pointerdown', this.handlePointerDown);
    this.canvas.removeEventListener('pointermove', this.handlePointerMove);
    this.canvas.removeEventListener('pointerup', this.handlePointerEnd);
    this.canvas.removeEventListener('pointercancel', this.handlePointerEnd);
    this.canvas.remove();
    this.toolbar.remove();
  }

  private selectColor(color: DrawColor): void {
    this.currentColor = color;
    for (const [c, btn] of this.colorBtns.entries()) {
      btn.classList.toggle('is-selected', c === color);
    }
  }

  private syncCanvasSize(): boolean {
    return syncCanvasElementSize(this.canvas, this.host);
  }

  private toNormalized(event: PointerEvent): { x: number; y: number } {
    const rect = this.canvas.getBoundingClientRect();
    const w = Math.max(1, rect.width);
    const h = Math.max(1, rect.height);
    return {
      x: Math.max(0, Math.min(1, (event.clientX - rect.left) / w)),
      y: Math.max(0, Math.min(1, (event.clientY - rect.top) / h)),
    };
  }

  private readonly handlePointerDown = (event: PointerEvent) => {
    if (!this.active || (this.activePointerId !== null && this.activePointerId !== event.pointerId)) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    this.syncCanvasSize();
    this.activePointerId = event.pointerId;
    try {
      this.canvas.setPointerCapture(event.pointerId);
    } catch {
      // Ignore pointer capture restriction
    }
    const pt = this.toNormalized(event);
    this.lastPoint = pt;

    // Ponto único ao tocar sem arrastar
    this.pushLocalSegment({
      x0: pt.x,
      y0: pt.y,
      x1: Math.min(1, pt.x + 0.0015),
      y1: Math.min(1, pt.y + 0.0015),
      color: this.currentColor,
    });
  };

  private readonly handlePointerMove = (event: PointerEvent) => {
    if (!this.active || this.activePointerId !== event.pointerId || !this.lastPoint) {
      return;
    }
    event.preventDefault();
    const pt = this.toNormalized(event);
    const dx = pt.x - this.lastPoint.x;
    const dy = pt.y - this.lastPoint.y;
    if (dx * dx + dy * dy < 0.000012) {
      return;
    }

    this.pushLocalSegment({
      x0: this.lastPoint.x,
      y0: this.lastPoint.y,
      x1: pt.x,
      y1: pt.y,
      color: this.currentColor,
    });
    this.lastPoint = pt;
  };

  private readonly handlePointerEnd = (event: PointerEvent) => {
    if (this.activePointerId !== event.pointerId) {
      return;
    }
    this.activePointerId = null;
    this.lastPoint = null;
    this.flushOutbox();
  };

  private pushLocalSegment(seg: DrawSegment): void {
    const now = performance.now();
    this.strokes.push({ ...seg, createdAt: now });
    if (this.strokes.length > 1500) {
      this.strokes = this.strokes.slice(-1500);
    }
    this.ensureRenderLoop();

    this.pendingOutbox.push(seg);
    if (this.pendingOutbox.length >= 20) {
      this.flushOutbox();
      return;
    }
    if (this.flushTimer === null) {
      this.flushTimer = window.setTimeout(() => {
        this.flushTimer = null;
        this.flushOutbox();
      }, 45);
    }
  }

  private flushOutbox(): void {
    if (this.flushTimer !== null) {
      window.clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.pendingOutbox.length === 0) {
      return;
    }
    const batch = this.pendingOutbox.splice(0, 40);
    this.onSendSegments(batch);
  }

  private ensureRenderLoop(): void {
    if (this.rafId !== null || this.destroyed) {
      return;
    }
    const step = () => {
      this.rafId = null;
      if (this.destroyed) {
        return;
      }
      const hasRemaining = this.redrawNow();
      if (hasRemaining) {
        this.rafId = window.requestAnimationFrame(step);
      }
    };
    this.rafId = window.requestAnimationFrame(step);
  }

  private redrawNow(): boolean {
    if (!this.active && this.strokes.length === 0) {
      releaseCanvasMemory(this.canvas);
      return false;
    }
    const ctx = this.ctx;
    if (!ctx || !this.syncCanvasSize()) {
      return false;
    }
    this.strokes = renderTimedStrokes(ctx, this.canvas.width, this.canvas.height, this.strokes, 0.0032, 3, 9);
    if (this.strokes.length === 0 && !this.active) {
      releaseCanvasMemory(this.canvas);
    }
    return this.strokes.length > 0;
  }
}

export class TileDrawOverlay {
  private readonly host: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private strokes: TimedSegment[] = [];
  private rafId: number | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private destroyed = false;

  constructor(host: HTMLElement) {
    this.host = host;
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'portal-tile-draw-canvas';
    this.canvas.width = 0;
    this.canvas.height = 0;
    this.ctx = this.canvas.getContext('2d');
    this.host.appendChild(this.canvas);

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        if (this.strokes.length > 0 && syncCanvasElementSize(this.canvas, this.host)) {
          this.redrawNow();
        }
      });
      this.resizeObserver.observe(this.host);
    }
  }

  addSegments(segments: DrawSegment[]): void {
    if (this.destroyed || segments.length === 0) {
      return;
    }
    const now = performance.now();
    for (const seg of segments) {
      this.strokes.push({ ...seg, createdAt: now });
    }
    if (this.strokes.length > 1200) {
      this.strokes = this.strokes.slice(-1200);
    }
    this.ensureRenderLoop();
  }

  destroy(): void {
    this.destroyed = true;
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.canvas.remove();
  }

  private ensureRenderLoop(): void {
    if (this.rafId !== null || this.destroyed) {
      return;
    }
    const step = () => {
      this.rafId = null;
      if (this.destroyed) {
        return;
      }
      if (this.redrawNow()) {
        this.rafId = window.requestAnimationFrame(step);
      }
    };
    this.rafId = window.requestAnimationFrame(step);
  }

  private redrawNow(): boolean {
    if (this.strokes.length === 0) {
      releaseCanvasMemory(this.canvas);
      return false;
    }
    const ctx = this.ctx;
    if (!ctx || !syncCanvasElementSize(this.canvas, this.host)) {
      return false;
    }
    this.strokes = renderTimedStrokes(ctx, this.canvas.width, this.canvas.height, this.strokes, 0.0055, 2.5, 6);
    if (this.strokes.length === 0) {
      releaseCanvasMemory(this.canvas);
    }
    return this.strokes.length > 0;
  }
}

function releaseCanvasMemory(canvas: HTMLCanvasElement): void {
  if (canvas.width !== 0 || canvas.height !== 0) {
    canvas.width = 0;
    canvas.height = 0;
  }
}

function syncCanvasElementSize(canvas: HTMLCanvasElement, host: HTMLElement): boolean {
  let rect = canvas.getBoundingClientRect();
  if (rect.width < 10 || rect.height < 10) {
    rect = host.getBoundingClientRect();
  }
  if (rect.width < 10 || rect.height < 10) {
    return false;
  }
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const targetW = Math.round(rect.width * dpr);
  const targetH = Math.round(rect.height * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }
  return true;
}

function renderTimedStrokes(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  strokes: TimedSegment[],
  widthRatio: number,
  minPx: number,
  maxPx: number,
): TimedSegment[] {
  ctx.clearRect(0, 0, w, h);

  const now = performance.now();
  const alive: TimedSegment[] = [];
  for (const seg of strokes) {
    if (now - seg.createdAt < STROKE_TTL_MS) {
      alive.push(seg);
    }
  }

  if (alive.length === 0) {
    return alive;
  }

  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(minPx, Math.min(maxPx, w * widthRatio));

  for (const seg of alive) {
    const age = now - seg.createdAt;
    const remain = STROKE_TTL_MS - age;
    const alpha = remain < FADE_WINDOW_MS ? Math.max(0, remain / FADE_WINDOW_MS) : 1;
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = seg.color;
    ctx.beginPath();
    ctx.moveTo(seg.x0 * w, seg.y0 * h);
    ctx.lineTo(seg.x1 * w, seg.y1 * h);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  return alive;
}
