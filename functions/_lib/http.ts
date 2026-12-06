import { hasCloudflareSfuConfig, type PortalEnv } from './env';

const CF_REALTIME_API_BASE = 'https://rtc.live.cloudflare.com/v1';

export function corsHeaders(env: PortalEnv, request: Request): Record<string, string> {
  const configured = env.PORTAL_ALLOWED_ORIGIN?.trim() || '*';
  const reqOrigin = request.headers.get('Origin');

  let allowOrigin = '*';
  const headers: Record<string, string> = {
    'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Portal-Key',
    'Access-Control-Max-Age': '86400',
  };

  if (configured !== '*') {
    const allowedList = configured
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);

    if (reqOrigin && allowedList.includes(reqOrigin)) {
      allowOrigin = reqOrigin;
    } else {
      allowOrigin = allowedList[0] ?? '*';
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
): boolean {
  const expected = env.PORTAL_ACCESS_KEY?.trim();
  if (!expected) {
    return true;
  }

  const headerKey = request.headers.get('X-Portal-Key')?.trim() ?? '';
  const bodyStr = typeof bodyKey === 'string' ? bodyKey.trim() : '';
  const provided = headerKey || bodyStr;

  if (!provided) {
    return false;
  }

  return constantTimeEqual(provided, expected);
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
