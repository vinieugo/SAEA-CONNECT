import {
  hasLiveKitConfig,
  resolveActiveTransport,
  sanitizeSlug,
  type PortalEnv,
} from '../_lib/env';
import { jsonResponse, readJsonBody, verifyAccessKey } from '../_lib/http';
import { signLiveKitToken } from '../_lib/livekit-jwt';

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
  const body = (await readJsonBody<TokenRequestBody>(request)) ?? {};

  if (!verifyAccessKey(request, env, body.accessKey)) {
    return jsonResponse(
      {
        error: 'UNAUTHORIZED',
        message: 'Chave de acesso do portal ausente ou inválida.',
      },
      401,
    );
  }

  const room = sanitizeSlug(body.room, 96, 'portal-principal');
  const identity = sanitizeSlug(body.unit, 64, 'unidade');
  const displayName =
    typeof body.name === 'string' && body.name.trim()
      ? body.name.trim().slice(0, 80)
      : identity;
  const metadata = typeof body.metadata === 'string' ? body.metadata.slice(0, 512) : '';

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
      ttlSeconds: 6 * 3600,
    });

    return jsonResponse({
      provider: 'livekit',
      url: env.LIVEKIT_URL!.trim(),
      token,
      room,
      identity,
      expiresAt,
    });
  }

  return jsonResponse({
    provider: activeTransport,
    token: null,
    room,
    identity,
    message:
      activeTransport === 'cloudflare'
        ? 'Use /api/sfu/session e /api/sfu/tracks para negociar mídia com o Cloudflare Realtime SFU.'
        : 'Modo WebRTC local ativo; sinalização entre abas via BroadcastChannel.',
  });
};
