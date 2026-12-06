import { type PortalEnv } from '../_lib/env';
import { corsHeaders } from '../_lib/http';

export const onRequest: PagesFunction<PortalEnv> = async (context) => {
  const headers = corsHeaders(context.env, context.request);

  if (context.request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers,
    });
  }

  const response = await context.next();
  const nextHeaders = new Headers(response.headers);

  for (const [key, value] of Object.entries(headers)) {
    nextHeaders.set(key, value);
  }
  nextHeaders.set('Cache-Control', 'no-store');

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: nextHeaders,
  });
};
