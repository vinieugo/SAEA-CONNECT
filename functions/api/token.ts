import {
  hasLiveKitConfig,
  resolveActiveTransport,
  sanitizeSlug,
  type PortalEnv,
} from '../_lib/env';
import { jsonResponse, readJsonBody, verifyAccessKey } from '../_lib/http';
import { verifyDeviceCredentials } from '../_lib/kv-store';
import { signLiveKitToken } from '../_lib/livekit-jwt';
import { checkRateLimit, getClientIp } from '../_lib/rate-limit';

interface TokenRequestBody {
  room?: string;
  unit?: string;
  name?: string;
  metadata?: string;
  accessKey?: string;
  transport?: string;
}

export const onRequestPost: PagesFunction<PortalEnv> = async (context) => {
  const { request, env } = context;

  const clientIp = getClientIp(request);
  const rate = checkRateLimit(`token:${clientIp}`, 30, 60_000);
  if (!rate.allowed) {
    return jsonResponse(
      {
        error: 'RATE_LIMITED',
        message: 'Muitas solicitações de token em sequência. Aguarde alguns segundos.',
      },
      429,
      { 'Retry-After': String(rate.retryAfterSec) },
    );
  }

  const body = (await readJsonBody<TokenRequestBody>(request)) ?? {};
  let unitSlug = sanitizeSlug(body.unit, 48, 'unidade');

  const deviceIdHeader = request.headers.get('X-Device-Id');
  const deviceTokenHeader = request.headers.get('X-Device-Token');
  const verifiedDevice = await verifyDeviceCredentials(
    env,
    deviceIdHeader,
    deviceTokenHeader,
  );

  if (verifiedDevice) {
    // Dispositivo pareado fica estritamente travado à sua unidade atribuída no KV
    unitSlug = verifiedDevice.unitId;
  } else if (!verifyAccessKey(request, env, body.accessKey, unitSlug)) {
    return jsonResponse(
      {
        error: 'UNAUTHORIZED',
        message: `Chave de acesso ausente ou inválida para a unidade "${unitSlug}".`,
      },
      401,
    );
  }

  const room = sanitizeSlug(body.room, 96, 'portal-principal');
  if (!room.startsWith('portal-')) {
    return jsonResponse(
      {
        error: 'INVALID_ROOM',
        message: 'Nome de sala inválido para o Portal Escolar.',
      },
      400,
    );
  }

  const sessionSuffix = crypto.randomUUID().replace(/-/g, '').slice(0, 8);
  const identity = `${unitSlug}#${sessionSuffix}`;
  const displayName =
    typeof body.name === 'string' && body.name.trim()
      ? body.name.trim().slice(0, 80)
      : unitSlug;

  const metadata = JSON.stringify({
    unit: unitSlug,
    extra: typeof body.metadata === 'string' ? body.metadata.slice(0, 200) : '',
  });

  const requestedTransport = body.transport?.trim().toLowerCase();
  const activeTransport =
    requestedTransport === 'livekit' ||
    requestedTransport === 'cloudflare' ||
    requestedTransport === 'local'
      ? requestedTransport
      : resolveActiveTransport(env);

  if (activeTransport === 'livekit') {
    if (!hasLiveKitConfig(env)) {
      return jsonResponse(
        {
          error: 'LIVEKIT_NOT_CONFIGURED',
          message:
            'LiveKit selecionado, mas LIVEKIT_URL, LIVEKIT_API_KEY ou LIVEKIT_API_SECRET não estão configurados.',
        },
        503,
      );
    }

    const { token, expiresAt } = await signLiveKitToken({
      apiKey: env.LIVEKIT_API_KEY!.trim(),
      apiSecret: env.LIVEKIT_API_SECRET!.trim(),
      room,
      identity,
      name: displayName,
      metadata,
      attributes: { unit: unitSlug },
      ttlSeconds: 24 * 3600,
    });

    return jsonResponse({
      provider: 'livekit',
      url: env.LIVEKIT_URL!.trim(),
      token,
      room,
      unit: unitSlug,
      identity,
      expiresAt,
    });
  }

  return jsonResponse({
    provider: activeTransport,
    token: null,
    room,
    unit: unitSlug,
    identity,
    message:
      activeTransport === 'cloudflare'
        ? 'Use /api/sfu/session e /api/sfu/tracks para negociar mídia com o Cloudflare Realtime SFU.'
        : 'Modo WebRTC local ativo; sinalização entre abas via BroadcastChannel.',
  });
};
