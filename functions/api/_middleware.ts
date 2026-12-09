import { type PortalEnv } from '../_lib/env';
import { corsHeaders, isOriginAllowed, jsonResponse } from '../_lib/http';

function applyApiSecurityHeaders(target: Headers, cors: Record<string, string>): void {
  for (const [key, value] of Object.entries(cors)) {
    target.set(key, value);
  }
  target.set('Cache-Control', 'no-store');
  target.set('Pragma', 'no-cache');
  target.set('X-Content-Type-Options', 'nosniff');
  target.set('X-Frame-Options', 'DENY');
  target.set('Referrer-Policy', 'no-referrer');
  target.set('Cross-Origin-Resource-Policy', 'same-origin');
}

export const onRequest: PagesFunction<PortalEnv> = async (context) => {
  const headers = corsHeaders(context.env, context.request);

  if (!isOriginAllowed(context.env, context.request)) {
    if (context.request.method === 'OPTIONS') {
      return new Response(null, { status: 403, headers });
    }
    return jsonResponse(
      {
        error: 'ORIGIN_FORBIDDEN',
        message: 'Origem não autorizada para esta API do portal.',
      },
      403,
      headers,
    );
  }

  if (context.request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers,
    });
  }

  let response: Response;
  try {
    response = await context.next();
  } catch {
    const errResp = jsonResponse(
      {
        error: 'INTERNAL_ERROR',
        message: 'Erro interno do servidor.',
      },
      500,
      headers,
    );
    applyApiSecurityHeaders(errResp.headers, headers);
    return errResp;
  }

  const nextHeaders = new Headers(response.headers);
  applyApiSecurityHeaders(nextHeaders, headers);

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: nextHeaders,
  });
};
