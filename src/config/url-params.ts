import type {
  FitMode,
  PortalConfig,
  PortalMode,
  QualityPresetId,
  RouteMatch,
  TransportMode,
  VideoCodecPreference,
} from '../types/portal';
import { formatUnitLabel, sanitizeSlug } from './channels';

const ACCESS_KEY_STORAGE_KEY = 'saea-portal-access-key';
const ACTIVE_HOURS_PATTERN = /^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/;

function parseBooleanFlag(value: string | null, fallback = false): boolean {
  if (value === null) {
    return fallback;
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === '1' || normalized === 'true' || normalized === 'yes') {
    return true;
  }
  if (normalized === '0' || normalized === 'false' || normalized === 'no') {
    return false;
  }
  return fallback;
}

function parseNonNegativeInt(value: string | null, fallback = 0, max = 3600): number {
  if (!value) {
    return fallback;
  }
  const parsed = Number.parseInt(value, 10);
  if (Number.isNaN(parsed) || parsed < 0) {
    return fallback;
  }
  return Math.min(parsed, max);
}

function parseMode(value: string | null): PortalMode {
  return value?.trim().toLowerCase() === 'grid' ? 'grid' : 'mirror';
}

function parseQuality(value: string | null): QualityPresetId {
  const normalized = value?.trim().toLowerCase();
  if (normalized === 'eco' || normalized === 'balanced' || normalized === 'hd') {
    return normalized;
  }
  return 'balanced';
}

function parseTransport(value: string | null): TransportMode {
  const normalized = value?.trim().toLowerCase();
  if (
    normalized === 'auto' ||
    normalized === 'livekit' ||
    normalized === 'cloudflare' ||
    normalized === 'local'
  ) {
    return normalized;
  }
  return 'auto';
}

function parseFitMode(value: string | null): FitMode {
  return value?.trim().toLowerCase() === 'contain' ? 'contain' : 'cover';
}

function parseCodec(value: string | null): VideoCodecPreference | undefined {
  const normalized = value?.trim().toLowerCase();
  if (normalized === 'h264' || normalized === 'vp8' || normalized === 'vp9') {
    return normalized;
  }
  return undefined;
}

function parseActiveHours(value: string | null): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed || !ACTIVE_HOURS_PATTERN.test(trimmed)) {
    return undefined;
  }
  return trimmed;
}

function readStoredAccessKey(): string | undefined {
  try {
    const stored = window.sessionStorage.getItem(ACCESS_KEY_STORAGE_KEY)?.trim();
    return stored || undefined;
  } catch {
    return undefined;
  }
}

export function storeSessionAccessKey(accessKey?: string): void {
  if (!accessKey) {
    return;
  }
  try {
    window.sessionStorage.setItem(ACCESS_KEY_STORAGE_KEY, accessKey);
  } catch {
    // Ignore storage restrictions in hardened kiosk environments
  }
}

export function clearSessionAccessKey(): void {
  try {
    window.sessionStorage.removeItem(ACCESS_KEY_STORAGE_KEY);
  } catch {
    // Ignore storage restrictions
  }
}

export function parsePortalRoute(loc: Location): RouteMatch {
  const pathname = (loc.pathname.replace(/\/+$/, '') || '/').toLowerCase();

  if (
    pathname === '/tela' ||
    pathname === '/telas' ||
    pathname === '/screen' ||
    pathname === '/screens'
  ) {
    return { view: 'screen' };
  }

  const params = new URLSearchParams(loc.search);

  const hasPortalParams =
    params.has('unit') ||
    params.has('peer') ||
    params.has('channel') ||
    params.has('mode');

  if (pathname === '/' && !hasPortalParams) {
    return { view: 'admin' };
  }

  if (pathname !== '/portal' && !hasPortalParams) {
    return { view: 'screen' };
  }

  const rawUnit = params.get('unit') || 'sp-norte';
  const unit = sanitizeSlug(rawUnit, 48, 'sp-norte');
  const rawName = params.get('name')?.trim();
  const unitName = rawName ? rawName.slice(0, 64) : formatUnitLabel(unit);

  const rawPeer = params.get('peer')?.trim();
  const peer = rawPeer ? sanitizeSlug(rawPeer, 48, '') : undefined;
  const peerName = peer ? formatUnitLabel(peer) : undefined;

  const rawChannel = params.get('channel')?.trim();
  const channel = rawChannel ? sanitizeSlug(rawChannel, 64, '') : undefined;

  const mode = parseMode(params.get('mode'));
  const accessKey = params.get('key')?.trim() || readStoredAccessKey();

  const config: PortalConfig = {
    unit,
    unitName,
    peer: peer || undefined,
    peerName,
    channel: channel || undefined,
    mode,
    rotateSeconds: parseNonNegativeInt(params.get('rotate'), 0, 1800),
    quality: parseQuality(params.get('quality')),
    transport: parseTransport(params.get('transport')),
    codec: parseCodec(params.get('codec')),
    activeHours: parseActiveHours(params.get('activeHours')),
    presenceAdaptive: parseBooleanFlag(params.get('presence'), true),
    pushToTalk: parseBooleanFlag(params.get('ptt'), false),
    cameraQuery: params.get('camera')?.trim() || undefined,
    autoMuteSeconds: parseNonNegativeInt(params.get('autoMute'), 0, 600),
    fitMode: parseFitMode(params.get('fit')),
    mirrorSelf: parseBooleanFlag(params.get('mirrorSelf'), false),
    kiosk: parseBooleanFlag(params.get('kiosk'), false),
    accessKey,
    demoCamera: parseBooleanFlag(params.get('demo'), false),
  };

  return { view: 'portal', config };
}

export function buildPortalUrl(
  origin: string,
  config: Partial<PortalConfig>,
  options?: { includeAccessKey?: boolean },
): string {
  const url = new URL('/portal', origin);
  const params = url.searchParams;

  if (config.unit) {
    params.set('unit', sanitizeSlug(config.unit, 48, 'sp-norte'));
  }
  if (config.unitName && config.unitName !== formatUnitLabel(config.unit ?? 'sp-norte')) {
    params.set('name', config.unitName);
  }
  if (config.mode) {
    params.set('mode', config.mode);
  }
  if (config.mode === 'mirror' && config.peer) {
    params.set('peer', sanitizeSlug(config.peer, 48, ''));
  }
  if (config.channel) {
    params.set('channel', sanitizeSlug(config.channel, 64, ''));
  }
  if (config.rotateSeconds && config.rotateSeconds > 0) {
    params.set('rotate', String(config.rotateSeconds));
  }
  if (config.quality && config.quality !== 'balanced') {
    params.set('quality', config.quality);
  }
  if (config.transport && config.transport !== 'auto') {
    params.set('transport', config.transport);
  }
  if (config.codec && config.codec !== 'h264') {
    params.set('codec', config.codec);
  }
  if (config.activeHours) {
    params.set('activeHours', config.activeHours);
  }
  if (config.presenceAdaptive === false) {
    params.set('presence', '0');
  }
  if (config.pushToTalk) {
    params.set('ptt', '1');
  }
  if (config.cameraQuery) {
    params.set('camera', config.cameraQuery);
  }
  if (config.autoMuteSeconds && config.autoMuteSeconds > 0) {
    params.set('autoMute', String(config.autoMuteSeconds));
  }
  if (config.fitMode && config.fitMode !== 'cover') {
    params.set('fit', config.fitMode);
  }
  if (config.mirrorSelf) {
    params.set('mirrorSelf', '1');
  }
  if (config.kiosk) {
    params.set('kiosk', '1');
  }
  if (config.accessKey && options?.includeAccessKey !== false) {
    params.set('key', config.accessKey);
  }
  if (config.demoCamera) {
    params.set('demo', '1');
  }

  return url.toString();
}
