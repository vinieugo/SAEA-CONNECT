import { isValidSessionId, type PortalEnv } from '../../_lib/env';
import {
  jsonResponse,
  proxyCloudflareSfu,
  readJsonBody,
  verifyAccessKey,
} from '../../_lib/http';

interface TracksRequestBody {
  sessionId?: string;
  accessKey?: string;
  payload?: Record<string, unknown>;
  sessionDescription?: Record<string, unknown>;
  tracks?: unknown[];
}

export const onRequestPost: PagesFunction<PortalEnv> = async (context) => {
  const { request, env } = context;
  const body = await readJsonBody<TracksRequestBody>(request);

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

  const upstreamPayload = body.payload ?? {
    ...(body.sessionDescription ? { sessionDescription: body.sessionDescription } : {}),
    ...(Array.isArray(body.tracks) ? { tracks: body.tracks } : {}),
  };

  return proxyCloudflareSfu(
    env,
    `/sessions/${encodeURIComponent(body.sessionId)}/tracks/new`,
    'POST',
    upstreamPayload,
  );
};
