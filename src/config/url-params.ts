import type {
  FitMode,
  PortalConfig,
  PortalMode,
  QualityPresetId,
  RouteMatch,
  TransportMode,
} from '../types/portal';
import { formatUnitLabel, sanitizeSlug } from './channels';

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

export function parsePortalRoute(loc: Location): RouteMatch {
  const pathname = loc.pathname.replace(/\/+$/, '') || '/';
  const params = new URLSearchParams(loc.search);

  const hasPortalParams =
    params.has('unit') ||
    params.has('peer') ||
    params.has('channel') ||
    params.has('mode');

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
    cameraQuery: params.get('camera')?.trim() || undefined,
    autoMuteSeconds: parseNonNegativeInt(params.get('autoMute'), 0, 600),
    fitMode: parseFitMode(params.get('fit')),
    mirrorSelf: parseBooleanFlag(params.get('mirrorSelf'), false),
    kiosk: parseBooleanFlag(params.get('kiosk'), false),
    accessKey: params.get('key')?.trim() || undefined,
    demoCamera: parseBooleanFlag(params.get('demo'), false),
  };

  if (pathname === '/portal' || hasPortalParams) {
    return { view: 'portal', config };
  }

  return { view: 'launcher', config };
}

export function buildPortalUrl(origin: string, config: Partial<PortalConfig>): string {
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
  if (config.accessKey) {
    params.set('key', config.accessKey);
  }
  if (config.demoCamera) {
    params.set('demo', '1');
  }

  return url.toString();
}
