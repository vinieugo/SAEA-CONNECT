import {
  hasAnyAccessKey,
  hasCloudflareSfuConfig,
  parseUnitKeys,
  sanitizeSlug,
  type PortalEnv,
} from './env';

const CF_REALTIME_API_BASE = 'https://rtc.live.cloudflare.com/v1';

export function getAllowedOrigins(env: PortalEnv): string[] | null {
  const configured = env.PORTAL_ALLOWED_ORIGIN?.trim() || '*';
  if (configured === '*') {
    return null;
  }
  const list = configured
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  return list.length > 0 ? list : null;
}

export function isOriginAllowed(env: PortalEnv, request: Request): boolean {
  const allowedList = getAllowedOrigins(env);
  if (!allowedList) {
    return true;
  }
  const reqOrigin = request.headers.get('Origin')?.trim();
  if (!reqOrigin) {
    // Requisições sem header Origin (ex.: server-to-server) continuam sujeitas à PORTAL_ACCESS_KEY
    return true;
  }
  try {
    if (reqOrigin === new URL(request.url).origin) {
      return true;
    }
  } catch {
    // Ignore invalid request URL
  }
  return allowedList.includes(reqOrigin);
}

export function corsHeaders(env: PortalEnv, request: Request): Record<string, string> {
  const allowedList = getAllowedOrigins(env);
  const reqOrigin = request.headers.get('Origin')?.trim();

  let allowOrigin = '*';
  const headers: Record<string, string> = {
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers':
      'Content-Type, X-Portal-Key, X-Admin-Key, X-Device-Id, X-Device-Token',
    'Access-Control-Max-Age': '86400',
  };

  if (allowedList) {
    let isSelfOrigin = false;
    try {
      isSelfOrigin = Boolean(reqOrigin && reqOrigin === new URL(request.url).origin);
    } catch {
      isSelfOrigin = false;
    }

    if (reqOrigin && (isSelfOrigin || allowedList.includes(reqOrigin))) {
      allowOrigin = reqOrigin;
    } else {
      allowOrigin = allowedList[0];
    }
    headers['Vary'] = 'Origin';
  }

  headers['Access-Control-Allow-Origin'] = allowOrigin;
  return headers;
}

export function jsonResponse(
  data: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
  });
}

function constantTimeEqual(a: string, b: string): boolean {
  const encoder = new TextEncoder();
  const bytesA = encoder.encode(a);
  const bytesB = encoder.encode(b);
  const maxLen = Math.max(bytesA.length, bytesB.length);
  let diff = bytesA.length ^ bytesB.length;

  for (let i = 0; i < maxLen; i += 1) {
    const byteA = i < bytesA.length ? bytesA[i] : 0;
    const byteB = i < bytesB.length ? bytesB[i] : 0;
    diff |= byteA ^ byteB;
  }

  return diff === 0;
}

export function verifyAccessKey(
  request: Request,
  env: PortalEnv,
  bodyKey?: unknown,
  targetUnit?: string,
): boolean {
  if (!hasAnyAccessKey(env)) {
    return true;
  }

  const headerKey = request.headers.get('X-Portal-Key')?.trim() ?? '';
  const bodyStr = typeof bodyKey === 'string' ? bodyKey.trim() : '';
  const provided = headerKey || bodyStr;

  if (!provided) {
    return false;
  }

  const masterKey = env.PORTAL_ACCESS_KEY?.trim();
  if (masterKey && constantTimeEqual(provided, masterKey)) {
    return true;
  }

  if (targetUnit) {
    const unitSlug = sanitizeSlug(targetUnit, 48, '');
    const unitKeys = parseUnitKeys(env);
    const expectedUnitKey = unitSlug ? unitKeys[unitSlug] : undefined;
    if (expectedUnitKey && constantTimeEqual(provided, expectedUnitKey)) {
      return true;
    }
  }

  return false;
}

export async function readJsonBody<T>(request: Request): Promise<T | null> {
  try {
    const contentType = request.headers.get('Content-Type') ?? '';
    if (!contentType.includes('application/json')) {
      const text = await request.text();
      if (!text.trim()) {
        return null;
      }
      return JSON.parse(text) as T;
    }
    return (await request.json()) as T;
  } catch {
    return null;
  }
}

export async function proxyCloudflareSfu(
  env: PortalEnv,
  pathSuffix: string,
  method: 'POST' | 'PUT',
  payload: unknown,
): Promise<Response> {
  if (!hasCloudflareSfuConfig(env)) {
    return jsonResponse(
      {
        error: 'CF_SFU_NOT_CONFIGURED',
        message: 'Configure CF_SFU_APP_ID e CF_SFU_APP_TOKEN nas variáveis de ambiente.',
      },
      503,
    );
  }

  const appId = env.CF_SFU_APP_ID!.trim();
  const appToken = env.CF_SFU_APP_TOKEN!.trim();
  const url = `${CF_REALTIME_API_BASE}/apps/${encodeURIComponent(appId)}${pathSuffix}`;

  try {
    const upstream = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${appToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload ?? {}),
    });

    const text = await upstream.text();
    let parsed: unknown;
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = { raw: text };
    }

    return jsonResponse(parsed, upstream.status);
  } catch (err) {
    return jsonResponse(
      {
        error: 'CF_SFU_UPSTREAM_ERROR',
        message: err instanceof Error ? err.message : 'Falha ao contatar Cloudflare Realtime SFU.',
      },
      502,
    );
  }
}
