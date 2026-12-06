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

export async function saveDeviceToKv(env: PortalEnv, device: StoredDevice): Promise<void> {
  if (!env.PORTAL_KV) {
    throw new Error('PORTAL_KV não configurado.');
  }
  await env.PORTAL_KV.put(`device:${device.deviceId}`, JSON.stringify(device));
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
