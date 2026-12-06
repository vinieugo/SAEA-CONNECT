import { type PortalEnv } from '../_lib/env';
import { corsHeaders, isOriginAllowed, jsonResponse } from '../_lib/http';

export const onRequest: PagesFunction<PortalEnv> = async (context) => {
  const headers = corsHeaders(context.env, context.request);

  if (context.request.method === 'OPTIONS') {
    if (!isOriginAllowed(context.env, context.request)) {
      return new Response(null, { status: 403, headers });
    }
    return new Response(null, {
      status: 204,
      headers,
    });
  }

  if (
    (context.request.method === 'POST' ||
      context.request.method === 'PUT' ||
      context.request.method === 'DELETE') &&
    !isOriginAllowed(context.env, context.request)
  ) {
    return jsonResponse(
      {
        error: 'ORIGIN_FORBIDDEN',
        message: 'Origem não autorizada para esta API do portal.',
      },
      403,
      headers,
    );
  }

  const response = await context.next();
  const nextHeaders = new Headers(response.headers);

  for (const [key, value] of Object.entries(headers)) {
    nextHeaders.set(key, value);
  }
  nextHeaders.set('Cache-Control', 'no-store');
  nextHeaders.set('X-Content-Type-Options', 'nosniff');

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: nextHeaders,
  });
};
