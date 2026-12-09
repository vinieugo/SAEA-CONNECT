import { sanitizeSlug, type PortalEnv, type QualityPresetId } from './env';

export interface StoredUnit {
  id: string;
  name: string;
  location?: string;
  lat?: number;
  lon?: number;
  timezone?: string;
}

export interface StoredDevice {
  deviceId: string;
  label: string;
  unitId: string;
  mode: 'mirror' | 'grid';
  peerUnitId?: string;
  channel?: string;
  rotateSeconds: number;
  quality: QualityPresetId;
  activeHours?: string;
  pushToTalk?: boolean;
  tokenHash: string;
  createdAt: number;
  lastSeenAt: number;
  revoked: boolean;
  configVersion: number;
}

export interface PairingRecord {
  code: string;
  deviceId: string;
  createdAt: number;
  status: 'pending' | 'approved';
  unitId?: string;
  deviceToken?: string;
}

export type GridResolutionMode = '180p' | '360p' | '720p';
export type AmbientProfileMode = 'ultra' | 'balanced' | 'smooth';
export type MicPolicyMode = 'user' | 'locked_open' | 'locked_closed';

export interface StoredTrafficSettings {
  gridResolution: GridResolutionMode;
  expandedQuality: QualityPresetId;
  presenceAdaptive: boolean;
  ambientProfile: AmbientProfileMode;
  defaultActiveHours: string;
  dailyNotice?: string;
  micPolicy?: MicPolicyMode;
  version: number;
  updatedAt: number;
}

export const DEFAULT_TRAFFIC_SETTINGS: StoredTrafficSettings = {
  gridResolution: '180p',
  expandedQuality: 'balanced',
  presenceAdaptive: true,
  ambientProfile: 'ultra',
  defaultActiveHours: '07:00-18:00',
  dailyNotice: '',
  micPolicy: 'user',
  version: 1,
  updatedAt: 0,
};

export const DEFAULT_UNITS_CATALOG: StoredUnit[] = [
  {
    id: 'sp-norte',
    name: 'Unidade SP Norte',
    location: 'São Paulo',
    lat: -23.5505,
    lon: -46.6333,
    timezone: 'America/Sao_Paulo',
  },
  {
    id: 'rj-sul',
    name: 'Unidade RJ Sul',
    location: 'Rio de Janeiro',
    lat: -22.9068,
    lon: -43.1729,
    timezone: 'America/Sao_Paulo',
  },
  {
    id: 'bh-centro',
    name: 'Unidade BH Centro',
    location: 'Belo Horizonte',
    lat: -19.9167,
    lon: -43.9345,
    timezone: 'America/Sao_Paulo',
  },
  {
    id: 'poa-leste',
    name: 'Unidade POA Leste',
    location: 'Porto Alegre',
    lat: -30.0346,
    lon: -51.2177,
    timezone: 'America/Sao_Paulo',
  },
];

const UNITS_KEY = 'catalog:units';
const DEVICES_INDEX_KEY = 'devices:index';
const TRAFFIC_KEY = 'settings:traffic';
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function generateRandomToken(prefix = 'saea_dev'): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `${prefix}_${hex}`;
}

export function generatePairingCode(): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  let raw = '';
  for (let i = 0; i < 6; i += 1) {
    raw += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return `${raw.slice(0, 3)}-${raw.slice(3, 6)}`;
}

export function normalizePairingCode(input: string): string {
  const clean = input.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  if (clean.length !== 6) {
    return '';
  }
  return `${clean.slice(0, 3)}-${clean.slice(3, 6)}`;
}

export async function listUnitsFromKv(env: PortalEnv): Promise<StoredUnit[]> {
  if (!env.PORTAL_KV) {
    return DEFAULT_UNITS_CATALOG;
  }
  try {
    const stored = await env.PORTAL_KV.get<StoredUnit[]>(UNITS_KEY, 'json');
    if (Array.isArray(stored) && stored.length > 0) {
      return stored;
    }
  } catch {
    // Fallback to default catalog
  }
  return DEFAULT_UNITS_CATALOG;
}

export async function saveUnitsToKv(env: PortalEnv, units: StoredUnit[]): Promise<void> {
  if (!env.PORTAL_KV) {
    throw new Error('PORTAL_KV não configurado.');
  }
  const clean = units
    .filter((u) => u && typeof u.name === 'string' && u.name.trim())
    .map((u) => ({
      id: sanitizeSlug(u.id || u.name, 48, 'unidade'),
      name: u.name.trim().slice(0, 64),
      location: u.location?.trim().slice(0, 48) || undefined,
      lat: typeof u.lat === 'number' && Number.isFinite(u.lat) ? u.lat : undefined,
      lon: typeof u.lon === 'number' && Number.isFinite(u.lon) ? u.lon : undefined,
      timezone: u.timezone?.trim().slice(0, 48) || undefined,
    }));

  await env.PORTAL_KV.put(UNITS_KEY, JSON.stringify(clean));
}

export async function getDeviceFromKv(
  env: PortalEnv,
  deviceId: string,
): Promise<StoredDevice | null> {
  if (!env.PORTAL_KV || !deviceId) {
    return null;
  }
  try {
    return await env.PORTAL_KV.get<StoredDevice>(`device:${deviceId}`, 'json');
  } catch {
    return null;
  }
}

export async function verifyDeviceCredentials(
  env: PortalEnv,
  deviceId: string | null,
  deviceToken: string | null,
): Promise<StoredDevice | null> {
  if (!env.PORTAL_KV || !deviceId?.trim() || !deviceToken?.trim()) {
    return null;
  }
  const device = await getDeviceFromKv(env, deviceId.trim());
  if (!device || device.revoked) {
    return null;
  }
  const hash = await sha256Hex(deviceToken.trim());
  if (hash.length !== device.tokenHash.length) {
    return null;
  }
  let diff = 0;
  for (let i = 0; i < hash.length; i += 1) {
    diff |= hash.charCodeAt(i) ^ device.tokenHash.charCodeAt(i);
  }
  return diff === 0 ? device : null;
}

export async function listDevicesFromKv(env: PortalEnv): Promise<StoredDevice[]> {
  if (!env.PORTAL_KV) {
    return [];
  }
  const ids = (await env.PORTAL_KV.get<string[]>(DEVICES_INDEX_KEY, 'json')) ?? [];
  const results = await Promise.all(ids.map((id) => getDeviceFromKv(env, id)));
  return results.filter((d): d is StoredDevice => Boolean(d));
}

export async function saveDeviceToKv(
  env: PortalEnv,
  device: StoredDevice,
  options?: { skipIndexUpdate?: boolean },
): Promise<void> {
  if (!env.PORTAL_KV) {
    throw new Error('PORTAL_KV não configurado.');
  }
  await env.PORTAL_KV.put(`device:${device.deviceId}`, JSON.stringify(device));
  if (options?.skipIndexUpdate) {
    return;
  }
  const ids = (await env.PORTAL_KV.get<string[]>(DEVICES_INDEX_KEY, 'json')) ?? [];
  if (!ids.includes(device.deviceId)) {
    ids.push(device.deviceId);
    await env.PORTAL_KV.put(DEVICES_INDEX_KEY, JSON.stringify(ids));
  }
}

export async function deleteDeviceFromKv(env: PortalEnv, deviceId: string): Promise<void> {
  if (!env.PORTAL_KV) {
    throw new Error('PORTAL_KV não configurado.');
  }
  await env.PORTAL_KV.delete(`device:${deviceId}`);
  const ids = (await env.PORTAL_KV.get<string[]>(DEVICES_INDEX_KEY, 'json')) ?? [];
  const next = ids.filter((id) => id !== deviceId);
  await env.PORTAL_KV.put(DEVICES_INDEX_KEY, JSON.stringify(next));
}

function normalizeGridResolution(v: unknown): GridResolutionMode {
  if (v === '180p' || v === '360p' || v === '720p') {
    return v;
  }
  return DEFAULT_TRAFFIC_SETTINGS.gridResolution;
}

function normalizeQuality(v: unknown): QualityPresetId {
  if (v === 'eco' || v === 'balanced' || v === 'hd') {
    return v;
  }
  return DEFAULT_TRAFFIC_SETTINGS.expandedQuality;
}

function normalizeAmbientProfile(v: unknown): AmbientProfileMode {
  if (v === 'ultra' || v === 'balanced' || v === 'smooth') {
    return v;
  }
  return DEFAULT_TRAFFIC_SETTINGS.ambientProfile;
}

function normalizeActiveHours(v: unknown): string {
  if (typeof v !== 'string') {
    return '';
  }
  const trimmed = v.trim().slice(0, 16);
  return /^\d{2}:\d{2}-\d{2}:\d{2}$/.test(trimmed) ? trimmed : '';
}

function normalizeDailyNotice(v: unknown): string {
  if (typeof v !== 'string') {
    return '';
  }
  return v.trim().replace(/\s+/g, ' ').slice(0, 140);
}

function normalizeMicPolicy(v: unknown): MicPolicyMode {
  if (v === 'user' || v === 'locked_open' || v === 'locked_closed') {
    return v;
  }
  return 'user';
}

export async function getTrafficSettingsFromKv(
  env: PortalEnv,
): Promise<StoredTrafficSettings> {
  if (!env.PORTAL_KV) {
    return { ...DEFAULT_TRAFFIC_SETTINGS };
  }
  try {
    const stored = await env.PORTAL_KV.get<Partial<StoredTrafficSettings>>(TRAFFIC_KEY, 'json');
    if (stored && typeof stored === 'object') {
      return {
        gridResolution: normalizeGridResolution(stored.gridResolution),
        expandedQuality: normalizeQuality(stored.expandedQuality),
        presenceAdaptive:
          typeof stored.presenceAdaptive === 'boolean'
            ? stored.presenceAdaptive
            : DEFAULT_TRAFFIC_SETTINGS.presenceAdaptive,
        ambientProfile: normalizeAmbientProfile(stored.ambientProfile),
        defaultActiveHours:
          typeof stored.defaultActiveHours === 'string'
            ? normalizeActiveHours(stored.defaultActiveHours)
            : DEFAULT_TRAFFIC_SETTINGS.defaultActiveHours,
        dailyNotice:
          typeof stored.dailyNotice === 'string'
            ? normalizeDailyNotice(stored.dailyNotice)
            : '',
        micPolicy: normalizeMicPolicy(stored.micPolicy),
        version:
          typeof stored.version === 'number' && Number.isFinite(stored.version) && stored.version > 0
            ? stored.version
            : 1,
        updatedAt: typeof stored.updatedAt === 'number' ? stored.updatedAt : 0,
      };
    }
  } catch {
    // Fallback to defaults
  }
  return { ...DEFAULT_TRAFFIC_SETTINGS };
}

export async function saveTrafficSettingsToKv(
  env: PortalEnv,
  input: Partial<StoredTrafficSettings>,
): Promise<StoredTrafficSettings> {
  if (!env.PORTAL_KV) {
    throw new Error('PORTAL_KV não configurado.');
  }
  const current = await getTrafficSettingsFromKv(env);
  const next: StoredTrafficSettings = {
    gridResolution:
      input.gridResolution !== undefined
        ? normalizeGridResolution(input.gridResolution)
        : current.gridResolution,
    expandedQuality:
      input.expandedQuality !== undefined
        ? normalizeQuality(input.expandedQuality)
        : current.expandedQuality,
    presenceAdaptive:
      typeof input.presenceAdaptive === 'boolean'
        ? input.presenceAdaptive
        : current.presenceAdaptive,
    ambientProfile:
      input.ambientProfile !== undefined
        ? normalizeAmbientProfile(input.ambientProfile)
        : current.ambientProfile,
    defaultActiveHours:
      input.defaultActiveHours !== undefined
        ? normalizeActiveHours(input.defaultActiveHours)
        : current.defaultActiveHours,
    dailyNotice:
      input.dailyNotice !== undefined
        ? normalizeDailyNotice(input.dailyNotice)
        : current.dailyNotice ?? '',
    micPolicy:
      input.micPolicy !== undefined
        ? normalizeMicPolicy(input.micPolicy)
        : current.micPolicy ?? 'user',
    version: current.version + 1,
    updatedAt: Date.now(),
  };

  await env.PORTAL_KV.put(TRAFFIC_KEY, JSON.stringify(next));
  return next;
}

export interface HourlyTrafficBucket {
  hour: number;
  rxBytes: number;
  txBytes: number;
  activeSeconds: number;
  deviceIds: string[];
}

export interface DailyTrafficMetrics {
  date: string;
  updatedAt: number;
  hours: HourlyTrafficBucket[];
}

const METRICS_TTL_SECONDS = 60 * 60 * 24 * 14;

export function getSaoPauloDateAndHour(nowMs = Date.now()): { date: string; hour: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hour12: false,
  }).formatToParts(new Date(nowMs));

  const map = new Map<string, string>();
  for (const part of parts) {
    map.set(part.type, part.value);
  }
  const year = map.get('year') ?? '2026';
  const month = map.get('month') ?? '01';
  const day = map.get('day') ?? '01';
  const rawHour = Number(map.get('hour') ?? '0');
  const hour = Number.isFinite(rawHour) ? (rawHour === 24 ? 0 : Math.max(0, Math.min(23, rawHour))) : 0;

  return {
    date: `${year}-${month}-${day}`,
    hour,
  };
}

export function createEmptyDailyMetrics(date: string): DailyTrafficMetrics {
  const hours: HourlyTrafficBucket[] = [];
  for (let h = 0; h < 24; h += 1) {
    hours.push({
      hour: h,
      rxBytes: 0,
      txBytes: 0,
      activeSeconds: 0,
      deviceIds: [],
    });
  }
  return {
    date,
    updatedAt: 0,
    hours,
  };
}

export async function getDailyTrafficMetricsFromKv(
  env: PortalEnv,
  requestedDate?: string,
): Promise<DailyTrafficMetrics> {
  const fallbackDate = getSaoPauloDateAndHour().date;
  const targetDate =
    requestedDate && /^\d{4}-\d{2}-\d{2}$/.test(requestedDate.trim())
      ? requestedDate.trim()
      : fallbackDate;

  const base = createEmptyDailyMetrics(targetDate);
  if (!env.PORTAL_KV) {
    return base;
  }

  try {
    const stored = await env.PORTAL_KV.get<Partial<DailyTrafficMetrics>>(
      `metrics:hourly:${targetDate}`,
      'json',
    );
    if (stored && Array.isArray(stored.hours)) {
      for (const item of stored.hours) {
        if (
          item &&
          typeof item.hour === 'number' &&
          item.hour >= 0 &&
          item.hour <= 23
        ) {
          const idx = Math.floor(item.hour);
          base.hours[idx] = {
            hour: idx,
            rxBytes: typeof item.rxBytes === 'number' && item.rxBytes > 0 ? item.rxBytes : 0,
            txBytes: typeof item.txBytes === 'number' && item.txBytes > 0 ? item.txBytes : 0,
            activeSeconds:
              typeof item.activeSeconds === 'number' && item.activeSeconds > 0
                ? item.activeSeconds
                : 0,
            deviceIds: Array.isArray(item.deviceIds)
              ? item.deviceIds.filter((id): id is string => typeof id === 'string').slice(0, 100)
              : [],
          };
        }
      }
      base.updatedAt = typeof stored.updatedAt === 'number' ? stored.updatedAt : 0;
    }
  } catch {
    // Fallback to empty day
  }

  return base;
}

export async function recordDeviceTrafficTelemetry(
  env: PortalEnv,
  deviceId: string,
  rxBytes: number,
  txBytes: number,
  activeSeconds: number,
): Promise<void> {
  if (!env.PORTAL_KV || !deviceId) {
    return;
  }
  const safeRx = Math.max(0, Math.min(5_000_000_000, Math.round(rxBytes || 0)));
  const safeTx = Math.max(0, Math.min(5_000_000_000, Math.round(txBytes || 0)));
  const safeSec = Math.max(0, Math.min(3600, Math.round(activeSeconds || 0)));

  if (safeRx === 0 && safeTx === 0 && safeSec === 0) {
    return;
  }

  const { date, hour } = getSaoPauloDateAndHour();
  const daily = await getDailyTrafficMetricsFromKv(env, date);
  const bucket = daily.hours[hour];
  if (!bucket) {
    return;
  }

  bucket.rxBytes += safeRx;
  bucket.txBytes += safeTx;
  bucket.activeSeconds += safeSec;
  if (!bucket.deviceIds.includes(deviceId) && bucket.deviceIds.length < 100) {
    bucket.deviceIds.push(deviceId);
  }
  daily.updatedAt = Date.now();

  await env.PORTAL_KV.put(`metrics:hourly:${date}`, JSON.stringify(daily), {
    expirationTtl: METRICS_TTL_SECONDS,
  });
}

export function verifyAdminRequest(request: Request, env: PortalEnv): boolean {
  const expected = env.PORTAL_ADMIN_KEY?.trim() || env.PORTAL_ACCESS_KEY?.trim();
  if (!expected) {
    return true;
  }
  const provided =
    request.headers.get('X-Admin-Key')?.trim() ||
    request.headers.get('X-Portal-Key')?.trim() ||
    '';
  if (!provided || provided.length !== expected.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < provided.length; i += 1) {
    diff |= provided.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
}
