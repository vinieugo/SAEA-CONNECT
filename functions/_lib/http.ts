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
    // Requisições sem header Origin (ex.: server-to-server) continuam sujeitas à autenticação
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
      'Content-Type, X-Portal-Key, X-Admin-Key, X-Device-Id, X-Device-Token, X-Pair-Secret',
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

/**
 * Comparação em tempo constante via digest SHA-256 (elimina vazamento de comprimento).
 */
export async function constantTimeSecretEqual(a: string, b: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(a)),
    crypto.subtle.digest('SHA-256', encoder.encode(b)),
  ]);
  const bytesA = new Uint8Array(hashA);
  const bytesB = new Uint8Array(hashB);
  let diff = 0;
  for (let i = 0; i < 32; i += 1) {
    diff |= bytesA[i] ^ bytesB[i];
  }
  return diff === 0;
}

export async function verifyAccessKey(
  request: Request,
  env: PortalEnv,
  bodyKey?: unknown,
  targetUnit?: string,
): Promise<boolean> {
  // FAIL-CLOSED: nunca libera acesso se nenhuma chave foi configurada no servidor
  if (!hasAnyAccessKey(env)) {
    return false;
  }

  const headerKey = request.headers.get('X-Portal-Key')?.trim() ?? '';
  const bodyStr = typeof bodyKey === 'string' ? bodyKey.trim() : '';
  const provided = headerKey || bodyStr;

  if (!provided) {
    return false;
  }

  const masterKey = env.PORTAL_ACCESS_KEY?.trim();
  if (masterKey && (await constantTimeSecretEqual(provided, masterKey))) {
    return true;
  }

  if (targetUnit) {
    const unitSlug = sanitizeSlug(targetUnit, 48, '');
    const unitKeys = parseUnitKeys(env);
    const expectedUnitKey = unitSlug ? unitKeys[unitSlug] : undefined;
    if (expectedUnitKey && (await constantTimeSecretEqual(provided, expectedUnitKey))) {
      return true;
    }
  }

  return false;
}

export async function readJsonBody<T>(
  request: Request,
  maxBytes = 32_768,
): Promise<T | null> {
  try {
    const contentType = request.headers.get('Content-Type')?.toLowerCase() ?? '';
    if (!contentType.includes('application/json')) {
      return null;
    }

    const contentLengthHeader = request.headers.get('Content-Length');
    if (contentLengthHeader) {
      const declared = Number.parseInt(contentLengthHeader, 10);
      if (Number.isFinite(declared) && declared > maxBytes) {
        return null;
      }
    }

    const text = await request.text();
    if (!text.trim()) {
      return null;
    }
    if (new TextEncoder().encode(text).byteLength > maxBytes) {
      return null;
    }

    return JSON.parse(text) as T;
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

  if (
    !pathSuffix.startsWith('/sessions/') ||
    pathSuffix.includes('..') ||
    /[\u0000-\u001F\u007F]/.test(pathSuffix)
  ) {
    return jsonResponse(
      { error: 'INVALID_SFU_PATH', message: 'Caminho SFU inválido.' },
      400,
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
      return jsonResponse(
        {
          error: 'CF_SFU_UPSTREAM_ERROR',
          message: 'Resposta inválida recebida do serviço SFU.',
        },
        upstream.status >= 400 ? upstream.status : 502,
      );
    }

    return jsonResponse(parsed, upstream.status);
  } catch {
    return jsonResponse(
      {
        error: 'CF_SFU_UPSTREAM_ERROR',
        message: 'Falha na comunicação com o serviço SFU.',
      },
      502,
    );
  }
}
