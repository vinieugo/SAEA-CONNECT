import type { PortalEnv } from './env';
import { constantTimeSecretEqual, jsonResponse } from './http';

export const ADMIN_SESSION_TTL_SEC = 12 * 3600;
const HTTPS_COOKIE_NAME = '__Host-saea_admin';
const HTTP_COOKIE_NAME = 'saea_admin';

export interface AdminAuthResult {
  ok: boolean;
  status?: 401 | 503;
  error?: string;
  message?: string;
  method?: 'cookie' | 'header';
}

export function isHttpsRequest(request: Request): boolean {
  try {
    return new URL(request.url).protocol === 'https:';
  } catch {
    return false;
  }
}

export function getAdminKey(env: PortalEnv): string | null {
  const key = env.PORTAL_ADMIN_KEY?.trim();
  return key ? key : null;
}

function getAdminCookieName(request: Request): string {
  return isHttpsRequest(request) ? HTTPS_COOKIE_NAME : HTTP_COOKIE_NAME;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buf = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buf).set(bytes);
  return buf;
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function base64UrlDecode(str: string): Uint8Array | null {
  try {
    const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

async function importSessionHmacKey(adminKey: string): Promise<CryptoKey> {
  const derived = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`saea-admin-session-v1:${adminKey}`),
  );
  return crypto.subtle.importKey(
    'raw',
    derived,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
}

export async function createAdminSessionToken(
  env: PortalEnv,
): Promise<{ token: string; expiresAt: number } | null> {
  const adminKey = getAdminKey(env);
  if (!adminKey) {
    return null;
  }

  const iat = Math.floor(Date.now() / 1000);
  const exp = iat + ADMIN_SESSION_TTL_SEC;
  const payload = JSON.stringify({
    iat,
    exp,
    jti: crypto.randomUUID(),
  });

  const payloadB64 = base64UrlEncode(new TextEncoder().encode(payload));
  const hmacKey = await importSessionHmacKey(adminKey);
  const sig = await crypto.subtle.sign(
    'HMAC',
    hmacKey,
    toArrayBuffer(new TextEncoder().encode(payloadB64)),
  );
  const sigB64 = base64UrlEncode(new Uint8Array(sig));

  return {
    token: `${payloadB64}.${sigB64}`,
    expiresAt: exp,
  };
}

export async function verifyAdminSessionToken(
  env: PortalEnv,
  token: string,
): Promise<boolean> {
  const adminKey = getAdminKey(env);
  if (!adminKey || !token) {
    return false;
  }

  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return false;
  }

  const [payloadB64, sigB64] = parts;
  const sigBytes = base64UrlDecode(sigB64);
  const payloadBytes = base64UrlDecode(payloadB64);
  if (!sigBytes || !payloadBytes) {
    return false;
  }

  try {
    const hmacKey = await importSessionHmacKey(adminKey);
    const validSig = await crypto.subtle.verify(
      'HMAC',
      hmacKey,
      toArrayBuffer(sigBytes),
      toArrayBuffer(new TextEncoder().encode(payloadB64)),
    );
    if (!validSig) {
      return false;
    }

    const parsed = JSON.parse(new TextDecoder().decode(payloadBytes)) as {
      iat?: unknown;
      exp?: unknown;
    };
    const nowSec = Math.floor(Date.now() / 1000);
    if (
      typeof parsed.exp !== 'number' ||
      typeof parsed.iat !== 'number' ||
      !Number.isFinite(parsed.exp) ||
      !Number.isFinite(parsed.iat)
    ) {
      return false;
    }
    if (parsed.exp <= nowSec || parsed.iat > nowSec + 60) {
      return false;
    }

    return true;
  } catch {
    return false;
  }
}

export function parseCookie(request: Request, name: string): string | null {
  const raw = request.headers.get('Cookie');
  if (!raw) {
    return null;
  }
  const parts = raw.split(';');
  for (const part of parts) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) {
      continue;
    }
    const key = part.slice(0, eqIdx).trim();
    if (key === name) {
      return part.slice(eqIdx + 1).trim();
    }
  }
  return null;
}

export function buildAdminSessionCookie(request: Request, token: string): string {
  const name = getAdminCookieName(request);
  const secureAttr = isHttpsRequest(request) ? '; Secure' : '';
  return `${name}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${ADMIN_SESSION_TTL_SEC}${secureAttr}`;
}

export function buildClearAdminCookie(request: Request): string {
  const name = getAdminCookieName(request);
  const secureAttr = isHttpsRequest(request) ? '; Secure' : '';
  return `${name}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secureAttr}`;
}

export async function authenticateAdminRequest(
  request: Request,
  env: PortalEnv,
): Promise<AdminAuthResult> {
  const adminKey = getAdminKey(env);
  if (!adminKey) {
    return {
      ok: false,
      status: 503,
      error: 'ADMIN_KEY_NOT_CONFIGURED',
      message: 'PORTAL_ADMIN_KEY não está configurada no servidor.',
    };
  }

  const cookieName = getAdminCookieName(request);
  const cookieToken = parseCookie(request, cookieName);
  if (cookieToken && (await verifyAdminSessionToken(env, cookieToken))) {
    return { ok: true, method: 'cookie' };
  }

  const headerKey = request.headers.get('X-Admin-Key')?.trim() ?? '';
  if (headerKey && (await constantTimeSecretEqual(headerKey, adminKey))) {
    return { ok: true, method: 'header' };
  }

  return {
    ok: false,
    status: 401,
    error: 'UNAUTHORIZED',
    message: 'Sessão expirada ou senha de administrador inválida.',
  };
}

export function adminAuthErrorResponse(auth: AdminAuthResult): Response {
  return jsonResponse(
    {
      error: auth.error ?? 'UNAUTHORIZED',
      message: auth.message ?? 'Não autorizado.',
    },
    auth.status ?? 401,
  );
}
