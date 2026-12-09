import {
  hasLiveKitConfig,
  resolveActiveTransport,
  sanitizeSlug,
  sanitizeText,
  type PortalEnv,
} from '../_lib/env';
import { jsonResponse, readJsonBody, verifyAccessKey } from '../_lib/http';
import {
  listUnitsFromKv,
  resolveAllowedRoomForDevice,
  verifyDeviceCredentialsDetailed,
  type StoredDevice,
} from '../_lib/kv-store';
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

  const body = (await readJsonBody<TokenRequestBody>(request, 8192)) ?? {};
  let unitSlug = sanitizeSlug(body.unit, 48, 'unidade');

  const deviceIdHeader = request.headers.get('X-Device-Id');
  const deviceTokenHeader = request.headers.get('X-Device-Token');
  let verifiedDevice: StoredDevice | null = null;

  if (deviceIdHeader || deviceTokenHeader) {
    const deviceAuth = await verifyDeviceCredentialsDetailed(
      env,
      deviceIdHeader,
      deviceTokenHeader,
    );
    if (deviceAuth.status === 'kv_error') {
      return jsonResponse(
        {
          error: 'KV_UNAVAILABLE',
          message: 'Serviço temporariamente indisponível ao validar dispositivo.',
        },
        503,
      );
    }
    if (deviceAuth.status !== 'ok') {
      return jsonResponse(
        {
          error: 'DEVICE_UNAUTHORIZED',
          message: 'Dispositivo não pareado ou revogado.',
        },
        401,
      );
    }
    verifiedDevice = deviceAuth.device;
  }

  let room: string;
  let displayName: string;

  if (verifiedDevice) {
    // Dispositivo pareado fica estritamente travado à sua unidade e sala atribuída no KV
    unitSlug = verifiedDevice.unitId;
    room = resolveAllowedRoomForDevice(verifiedDevice);
    const units = await listUnitsFromKv(env);
    const matchedUnit = units.find((u) => u.id === unitSlug);
    displayName = matchedUnit?.name || verifiedDevice.label || unitSlug;
  } else {
    const keyOk = await verifyAccessKey(request, env, body.accessKey, unitSlug);
    if (!keyOk) {
      return jsonResponse(
        {
          error: 'UNAUTHORIZED',
          message: `Chave de acesso ausente ou inválida para a unidade "${unitSlug}".`,
        },
        401,
      );
    }

    room = sanitizeSlug(body.room, 96, 'portal-principal');
    if (!room.startsWith('portal-')) {
      return jsonResponse(
        {
          error: 'INVALID_ROOM',
          message: 'Nome de sala inválido para o Portal Escolar.',
        },
        400,
      );
    }

    const cleanName = sanitizeText(body.name, 80);
    displayName = cleanName || unitSlug;
  }

  const sessionSuffix = crypto.randomUUID().replace(/-/g, '').slice(0, 8);
  const identity = `${unitSlug}#${sessionSuffix}`;

  const metadata = JSON.stringify({
    unit: unitSlug,
    extra: verifiedDevice ? '' : sanitizeText(body.metadata, 120),
  });

  // Trava transporte ao configurado no servidor (nunca permite downgrade arbitrário via cliente)
  const activeTransport = resolveActiveTransport(env);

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
      ttlSeconds: 15 * 60,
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
