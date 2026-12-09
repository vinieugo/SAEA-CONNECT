import type {
  DrawColor,
  DrawSegment,
  PortalSignal,
  ReactionEmoji,
} from '../types/portal';

export const ALLOWED_REACTIONS: readonly ReactionEmoji[] = ['👋', '❤️', '⭐', '😂'];
export const ALLOWED_GREETINGS: readonly string[] = [
  'Bom dia!',
  'Bom intervalo!',
  'Tudo bem aí?',
  'Parabéns!',
];
export const ALLOWED_DRAW_COLORS: readonly DrawColor[] = [
  '#ffffff',
  '#38bdf8',
  '#34d399',
  '#fbbf24',
];

const REACTION_SET = new Set<string>(ALLOWED_REACTIONS);
const GREETING_SET = new Set<string>(ALLOWED_GREETINGS);
const DRAW_COLOR_SET = new Set<string>(ALLOWED_DRAW_COLORS);

function cleanLabel(value: unknown, fallback: string, maxLen = 64): string {
  if (typeof value !== 'string') {
    return fallback;
  }
  const cleaned = value
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
  return cleaned || fallback;
}

function cleanUnitSlug(value: unknown, fallback = 'unidade'): string {
  if (typeof value !== 'string') {
    return fallback;
  }
  const cleaned = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 48);
  return cleaned || fallback;
}

export function sanitizeIncomingSignal(
  raw: unknown,
  trustedOrigin?: { unit: string; name?: string },
): PortalSignal | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }

  const parsed = raw as Record<string, unknown>;
  const fromUnit = trustedOrigin
    ? cleanUnitSlug(trustedOrigin.unit, 'unidade')
    : cleanUnitSlug(parsed.fromUnit, 'unidade');
  const fromName = trustedOrigin?.name
    ? cleanLabel(trustedOrigin.name, fromUnit, 64)
    : cleanLabel(parsed.fromName, fromUnit, 64);

  const sentAt =
    typeof parsed.sentAt === 'number' && Number.isFinite(parsed.sentAt)
      ? parsed.sentAt
      : Date.now();

  if (parsed.type === 'wave') {
    return { type: 'wave', fromUnit, fromName, sentAt };
  }

  if (parsed.type === 'presence' && typeof parsed.present === 'boolean') {
    const activity =
      typeof parsed.activity === 'number' && Number.isFinite(parsed.activity)
        ? Math.max(0, Math.min(100, Math.round(parsed.activity)))
        : undefined;
    return {
      type: 'presence',
      fromUnit,
      fromName,
      present: parsed.present,
      ...(activity !== undefined ? { activity } : {}),
      sentAt,
    };
  }

  if (
    parsed.type === 'reaction' &&
    typeof parsed.emoji === 'string' &&
    REACTION_SET.has(parsed.emoji)
  ) {
    return {
      type: 'reaction',
      emoji: parsed.emoji as ReactionEmoji,
      fromUnit,
      fromName,
      sentAt,
    };
  }

  if (parsed.type === 'greeting' && typeof parsed.text === 'string') {
    const trimmed = parsed.text.trim();
    if (!GREETING_SET.has(trimmed)) {
      return null;
    }
    return {
      type: 'greeting',
      text: trimmed,
      fromUnit,
      fromName,
      sentAt,
    };
  }

  if (parsed.type === 'draw' && Array.isArray(parsed.segments)) {
    const segments: DrawSegment[] = [];
    for (const seg of parsed.segments.slice(0, 40)) {
      if (!seg || typeof seg !== 'object') {
        continue;
      }
      const s = seg as Record<string, unknown>;
      if (
        typeof s.x0 === 'number' &&
        typeof s.y0 === 'number' &&
        typeof s.x1 === 'number' &&
        typeof s.y1 === 'number' &&
        Number.isFinite(s.x0) &&
        Number.isFinite(s.y0) &&
        Number.isFinite(s.x1) &&
        Number.isFinite(s.y1) &&
        typeof s.color === 'string' &&
        DRAW_COLOR_SET.has(s.color)
      ) {
        segments.push({
          x0: Math.max(0, Math.min(1, s.x0)),
          y0: Math.max(0, Math.min(1, s.y0)),
          x1: Math.max(0, Math.min(1, s.x1)),
          y1: Math.max(0, Math.min(1, s.y1)),
          color: s.color as DrawColor,
        });
      }
    }
    if (segments.length === 0) {
      return null;
    }
    return {
      type: 'draw',
      segments,
      fromUnit,
      fromName,
      sentAt,
    };
  }

  return null;
}

interface SignalWindow {
  timestamps: number[];
}

export class IncomingSignalRateLimiter {
  private readonly windows = new Map<string, SignalWindow>();

  allow(signal: PortalSignal, now = Date.now()): boolean {
    let windowMs: number;
    let maxEvents: number;

    switch (signal.type) {
      case 'draw':
        windowMs = 2000;
        maxEvents = 30;
        break;
      case 'wave':
        windowMs = 10_000;
        maxEvents = 2;
        break;
      case 'presence':
        windowMs = 10_000;
        maxEvents = 10;
        break;
      case 'reaction':
      case 'greeting':
        windowMs = 5000;
        maxEvents = 4;
        break;
    }

    const key = `${signal.fromUnit}:${signal.type}`;
    let entry = this.windows.get(key);
    if (!entry) {
      if (this.windows.size > 200) {
        const oldest = this.windows.keys().next().value;
        if (oldest !== undefined) {
          this.windows.delete(oldest);
        }
      }
      entry = { timestamps: [] };
      this.windows.set(key, entry);
    }

    const cutoff = now - windowMs;
    entry.timestamps = entry.timestamps.filter((t) => t > cutoff);
    if (entry.timestamps.length >= maxEvents) {
      return false;
    }
    entry.timestamps.push(now);
    return true;
  }
}
