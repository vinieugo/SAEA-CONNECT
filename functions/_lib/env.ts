export type TransportMode = 'auto' | 'livekit' | 'cloudflare' | 'local';
export type ResolvedTransport = 'livekit' | 'cloudflare' | 'local';
export type QualityPresetId = 'eco' | 'balanced' | 'hd';

export interface PortalEnv {
  PORTAL_KV?: KVNamespace;
  PORTAL_TRANSPORT?: string;
  PORTAL_DEFAULT_QUALITY?: string;
  PORTAL_ALLOWED_ORIGIN?: string;
  PORTAL_CSP_CONNECT_ORIGINS?: string;
  PORTAL_ACCESS_KEY?: string;
  PORTAL_ADMIN_KEY?: string;
  PORTAL_UNIT_KEYS_JSON?: string;
  PORTAL_CHANNELS_JSON?: string;
  LIVEKIT_URL?: string;
  LIVEKIT_API_KEY?: string;
  LIVEKIT_API_SECRET?: string;
  CF_SFU_APP_ID?: string;
  CF_SFU_APP_TOKEN?: string;
  CF_SFU_SIGNALING_WS_URL?: string;
}

export function hasLiveKitConfig(env: PortalEnv): boolean {
  return Boolean(
    env.LIVEKIT_URL?.trim() &&
      env.LIVEKIT_API_KEY?.trim() &&
      env.LIVEKIT_API_SECRET?.trim(),
  );
}

export function hasCloudflareSfuConfig(env: PortalEnv): boolean {
  return Boolean(env.CF_SFU_APP_ID?.trim() && env.CF_SFU_APP_TOKEN?.trim());
}

export function resolveConfiguredTransport(env: PortalEnv): TransportMode {
  const raw = env.PORTAL_TRANSPORT?.trim().toLowerCase();
  if (raw === 'livekit' || raw === 'cloudflare' || raw === 'local' || raw === 'auto') {
    return raw;
  }
  return 'auto';
}

export function resolveActiveTransport(env: PortalEnv): ResolvedTransport {
  const configured = resolveConfiguredTransport(env);
  if (configured !== 'auto') {
    return configured;
  }
  if (hasLiveKitConfig(env)) {
    return 'livekit';
  }
  if (hasCloudflareSfuConfig(env)) {
    return 'cloudflare';
  }
  return 'local';
}

export function resolveDefaultQuality(env: PortalEnv): QualityPresetId {
  const raw = env.PORTAL_DEFAULT_QUALITY?.trim().toLowerCase();
  if (raw === 'eco' || raw === 'balanced' || raw === 'hd') {
    return raw;
  }
  return 'balanced';
}

export function sanitizeSlug(value: unknown, maxLen = 64, fallback = 'unidade'): string {
  if (typeof value !== 'string') {
    return fallback;
  }
  const cleaned = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, maxLen);

  return cleaned || fallback;
}

export function isValidSessionId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{8,128}$/.test(value);
}

export function isValidDeviceId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{8,64}$/.test(value);
}

export function sanitizeText(value: unknown, maxLen: number): string {
  if (typeof value !== 'string' || maxLen <= 0) {
    return '';
  }
  return value
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

const STRICT_ACTIVE_HOURS_RE = /^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/;

export function normalizeActiveHours(value: unknown): string {
  if (typeof value !== 'string') {
    return '';
  }
  const trimmed = value.trim().slice(0, 16);
  return STRICT_ACTIVE_HOURS_RE.test(trimmed) ? trimmed : '';
}

export function parseUnitKeys(env: PortalEnv): Record<string, string> {
  const raw = env.PORTAL_UNIT_KEYS_JSON?.trim();
  if (!raw) {
    return {};
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    const result: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'string' && v.trim()) {
        const slug = sanitizeSlug(k, 48, '');
        if (slug) {
          result[slug] = v.trim();
        }
      }
    }
    return result;
  } catch {
    return {};
  }
}

export function hasAnyAccessKey(env: PortalEnv): boolean {
  return Boolean(env.PORTAL_ACCESS_KEY?.trim()) || Object.keys(parseUnitKeys(env)).length > 0;
}
