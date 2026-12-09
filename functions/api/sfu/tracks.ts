import { isValidSessionId, type PortalEnv } from '../../_lib/env';
import {
  jsonResponse,
  proxyCloudflareSfu,
  readJsonBody,
  verifyAccessKey,
} from '../../_lib/http';
import { verifyDeviceCredentialsDetailed } from '../../_lib/kv-store';
import { checkRateLimit, getClientIp } from '../../_lib/rate-limit';

interface SdpInput {
  type?: unknown;
  sdp?: unknown;
}

interface TrackInput {
  location?: unknown;
  mid?: unknown;
  trackName?: unknown;
  sessionId?: unknown;
}

interface TracksRequestBody {
  sessionId?: string;
  accessKey?: string;
  sessionDescription?: SdpInput;
  tracks?: TrackInput[];
}

function sanitizeSdp(raw: unknown): { type: 'offer' | 'answer'; sdp: string } | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const obj = raw as SdpInput;
  if (
    (obj.type !== 'offer' && obj.type !== 'answer') ||
    typeof obj.sdp !== 'string' ||
    !obj.sdp.trim() ||
    obj.sdp.length > 32_768
  ) {
    return null;
  }
  return { type: obj.type, sdp: obj.sdp };
}

function sanitizeTrackItem(raw: unknown): Record<string, string> | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const item = raw as TrackInput;
  if (item.location !== 'local' && item.location !== 'remote') {
    return null;
  }
  if (
    typeof item.trackName !== 'string' ||
    !/^[a-zA-Z0-9_-]{1,80}$/.test(item.trackName.trim())
  ) {
    return null;
  }

  const out: Record<string, string> = {
    location: item.location,
    trackName: item.trackName.trim(),
  };

  if (item.location === 'local') {
    if (typeof item.mid !== 'string' || !/^[a-zA-Z0-9_-]{1,32}$/.test(item.mid.trim())) {
      return null;
    }
    out.mid = item.mid.trim();
  } else {
    if (!isValidSessionId(item.sessionId)) {
      return null;
    }
    out.sessionId = item.sessionId;
  }

  return out;
}

export const onRequestPost: PagesFunction<PortalEnv> = async (context) => {
  const { request, env } = context;

  const rate = checkRateLimit(`sfu:${getClientIp(request)}`, 60, 60_000);
  if (!rate.allowed) {
    return jsonResponse(
      { error: 'RATE_LIMITED', message: 'Muitas solicitações SFU. Aguarde.' },
      429,
      { 'Retry-After': String(rate.retryAfterSec) },
    );
  }

  const body = await readJsonBody<TracksRequestBody>(request, 65_536);
  if (!body) {
    return jsonResponse(
      { error: 'INVALID_BODY', message: 'Corpo JSON inválido.' },
      400,
    );
  }

  const deviceIdHeader = request.headers.get('X-Device-Id');
  const deviceTokenHeader = request.headers.get('X-Device-Token');
  let verifiedDevice = false;
  if (deviceIdHeader || deviceTokenHeader) {
    const auth = await verifyDeviceCredentialsDetailed(env, deviceIdHeader, deviceTokenHeader);
    if (auth.status === 'kv_error') {
      return jsonResponse(
        {
          error: 'KV_UNAVAILABLE',
          message: 'Serviço temporariamente indisponível ao validar dispositivo.',
        },
        503,
      );
    }
    verifiedDevice = auth.status === 'ok';
  }
  const keyOk = verifiedDevice ? true : await verifyAccessKey(request, env, body.accessKey);

  if (!keyOk) {
    return jsonResponse(
      { error: 'UNAUTHORIZED', message: 'Chave de acesso do portal ausente ou inválida.' },
      401,
    );
  }

  if (!isValidSessionId(body.sessionId)) {
    return jsonResponse(
      { error: 'INVALID_SESSION_ID', message: 'sessionId ausente ou em formato inválido.' },
      400,
    );
  }

  const cleanSdp = body.sessionDescription ? sanitizeSdp(body.sessionDescription) : null;
  if (body.sessionDescription && !cleanSdp) {
    return jsonResponse(
      { error: 'INVALID_SDP', message: 'sessionDescription em formato inválido.' },
      400,
    );
  }

  const cleanTracks: Record<string, string>[] = [];
  if (Array.isArray(body.tracks)) {
    if (body.tracks.length > 16) {
      return jsonResponse(
        { error: 'INVALID_TRACKS', message: 'Limite de trilhas por requisição excedido.' },
        400,
      );
    }
    for (const t of body.tracks) {
      const sanitized = sanitizeTrackItem(t);
      if (!sanitized) {
        return jsonResponse(
          { error: 'INVALID_TRACKS', message: 'Descritor de trilha inválido.' },
          400,
        );
      }
      cleanTracks.push(sanitized);
    }
  }

  if (!cleanSdp && cleanTracks.length === 0) {
    return jsonResponse(
      { error: 'INVALID_BODY', message: 'Informe sessionDescription ou tracks válidos.' },
      400,
    );
  }

  const upstreamPayload: Record<string, unknown> = {
    ...(cleanSdp ? { sessionDescription: cleanSdp } : {}),
    ...(cleanTracks.length > 0 ? { tracks: cleanTracks } : {}),
  };

  return proxyCloudflareSfu(
    env,
    `/sessions/${encodeURIComponent(body.sessionId)}/tracks/new`,
    'POST',
    upstreamPayload,
  );
};
