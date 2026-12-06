import { type PortalEnv } from '../../_lib/env';
import {
  jsonResponse,
  proxyCloudflareSfu,
  readJsonBody,
  verifyAccessKey,
} from '../../_lib/http';

interface SessionRequestBody {
  accessKey?: string;
  correlationId?: string;
}

export const onRequestPost: PagesFunction<PortalEnv> = async (context) => {
  const { request, env } = context;
  const body = (await readJsonBody<SessionRequestBody>(request)) ?? {};

  if (!verifyAccessKey(request, env, body.accessKey)) {
    return jsonResponse(
      {
        error: 'UNAUTHORIZED',
        message: 'Chave de acesso do portal ausente ou inválida.',
      },
      401,
    );
  }

  const query =
    typeof body.correlationId === 'string' && body.correlationId.trim()
      ? `?correlationId=${encodeURIComponent(body.correlationId.trim().slice(0, 64))}`
      : '';

  return proxyCloudflareSfu(env, `/sessions/new${query}`, 'POST', {});
};
