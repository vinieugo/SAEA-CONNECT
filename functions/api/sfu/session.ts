import { sanitizeSlug, type PortalEnv } from '../../_lib/env';
import {
  jsonResponse,
  proxyCloudflareSfu,
  readJsonBody,
  verifyAccessKey,
} from '../../_lib/http';
import { verifyDeviceCredentialsDetailed } from '../../_lib/kv-store';
import { checkRateLimit, getClientIp } from '../../_lib/rate-limit';

interface SessionRequestBody {
  accessKey?: string;
  correlationId?: string;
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

  const body = (await readJsonBody<SessionRequestBody>(request, 4096)) ?? {};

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
      {
        error: 'UNAUTHORIZED',
        message: 'Chave de acesso do portal ausente ou inválida.',
      },
      401,
    );
  }

  const cleanCorrelation =
    typeof body.correlationId === 'string' && body.correlationId.trim()
      ? sanitizeSlug(body.correlationId, 64, '')
      : '';
  const query = cleanCorrelation
    ? `?correlationId=${encodeURIComponent(cleanCorrelation)}`
    : '';

  return proxyCloudflareSfu(env, `/sessions/new${query}`, 'POST', {});
};
