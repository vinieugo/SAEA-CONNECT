import { isValidSessionId, type PortalEnv } from '../../_lib/env';
import {
  jsonResponse,
  proxyCloudflareSfu,
  readJsonBody,
  verifyAccessKey,
} from '../../_lib/http';
import { verifyDeviceCredentialsDetailed } from '../../_lib/kv-store';
import { checkRateLimit, getClientIp } from '../../_lib/rate-limit';

interface RenegotiateRequestBody {
  sessionId?: string;
  accessKey?: string;
  sessionDescription?: {
    type?: unknown;
    sdp?: unknown;
  };
}

export const onRequestPut: PagesFunction<PortalEnv> = async (context) => {
  const { request, env } = context;

  const rate = checkRateLimit(`sfu:${getClientIp(request)}`, 60, 60_000);
  if (!rate.allowed) {
    return jsonResponse(
      { error: 'RATE_LIMITED', message: 'Muitas solicitações SFU. Aguarde.' },
      429,
      { 'Retry-After': String(rate.retryAfterSec) },
    );
  }

  const body = await readJsonBody<RenegotiateRequestBody>(request, 65_536);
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

  const sdp = body.sessionDescription;
  if (
    !sdp ||
    typeof sdp !== 'object' ||
    (sdp.type !== 'offer' && sdp.type !== 'answer') ||
    typeof sdp.sdp !== 'string' ||
    !sdp.sdp.trim() ||
    sdp.sdp.length > 32_768
  ) {
    return jsonResponse(
      { error: 'MISSING_SDP', message: 'sessionDescription inválido ou ausente.' },
      400,
    );
  }

  return proxyCloudflareSfu(
    env,
    `/sessions/${encodeURIComponent(body.sessionId)}/renegotiate`,
    'PUT',
    { sessionDescription: { type: sdp.type, sdp: sdp.sdp } },
  );
};
