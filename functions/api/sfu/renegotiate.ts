import { isValidSessionId, type PortalEnv } from '../../_lib/env';
import {
  jsonResponse,
  proxyCloudflareSfu,
  readJsonBody,
  verifyAccessKey,
} from '../../_lib/http';

interface RenegotiateRequestBody {
  sessionId?: string;
  accessKey?: string;
  sessionDescription?: Record<string, unknown>;
}

export const onRequestPut: PagesFunction<PortalEnv> = async (context) => {
  const { request, env } = context;
  const body = await readJsonBody<RenegotiateRequestBody>(request);

  if (!body) {
    return jsonResponse(
      { error: 'INVALID_BODY', message: 'Corpo JSON inválido.' },
      400,
    );
  }

  if (!verifyAccessKey(request, env, body.accessKey)) {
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

  if (!body.sessionDescription) {
    return jsonResponse(
      { error: 'MISSING_SDP', message: 'sessionDescription é obrigatório para renegociar.' },
      400,
    );
  }

  return proxyCloudflareSfu(
    env,
    `/sessions/${encodeURIComponent(body.sessionId)}/renegotiate`,
    'PUT',
    { sessionDescription: body.sessionDescription },
  );
};
