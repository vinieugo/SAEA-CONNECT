import { authenticateAdminRequest, getAdminKey } from '../../_lib/admin-auth';
import type { PortalEnv } from '../../_lib/env';
import { jsonResponse } from '../../_lib/http';
import { checkRateLimit, getClientIp } from '../../_lib/rate-limit';

export const onRequestGet: PagesFunction<PortalEnv> = async (context) => {
  const { request, env } = context;
  const ip = getClientIp(request);

  const rate = checkRateLimit(`admin-session:${ip}`, 60, 60_000);
  if (!rate.allowed) {
    return jsonResponse(
      { error: 'RATE_LIMITED', message: 'Muitas consultas de sessão.' },
      429,
      { 'Retry-After': String(rate.retryAfterSec) },
    );
  }

  if (!getAdminKey(env)) {
    return jsonResponse({ authenticated: false, configured: false });
  }

  const auth = await authenticateAdminRequest(request, env);
  return jsonResponse({
    authenticated: auth.ok,
    configured: true,
  });
};
