import { resolveActiveTransport, type PortalEnv } from '../_lib/env';
import { jsonResponse } from '../_lib/http';

export const onRequestGet: PagesFunction<PortalEnv> = async (context) => {
  return jsonResponse({
    ok: true,
    service: 'saea-school-portal',
    transport: resolveActiveTransport(context.env),
    timestamp: new Date().toISOString(),
  });
};
