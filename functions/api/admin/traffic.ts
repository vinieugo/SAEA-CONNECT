import { adminAuthErrorResponse, authenticateAdminRequest } from '../../_lib/admin-auth';
import { type PortalEnv } from '../../_lib/env';
import { jsonResponse, readJsonBody } from '../../_lib/http';
import {
  getTrafficSettingsFromKv,
  saveTrafficSettingsToKv,
  type StoredTrafficSettings,
} from '../../_lib/kv-store';
import { checkRateLimit, getClientIp } from '../../_lib/rate-limit';

export const onRequestGet: PagesFunction<PortalEnv> = async (context) => {
  const ip = getClientIp(context.request);
  const rate = checkRateLimit(`admin:${ip}`, 120, 60_000);
  if (!rate.allowed) {
    return jsonResponse(
      { error: 'RATE_LIMITED', message: 'Muitas requisições administrativas.' },
      429,
      { 'Retry-After': String(rate.retryAfterSec) },
    );
  }

  const auth = await authenticateAdminRequest(context.request, context.env);
  if (!auth.ok) {
    return adminAuthErrorResponse(auth);
  }
  const traffic = await getTrafficSettingsFromKv(context.env);
  return jsonResponse({ traffic });
};

export const onRequestPut: PagesFunction<PortalEnv> = async (context) => {
  const ip = getClientIp(context.request);
  const rate = checkRateLimit(`admin:${ip}`, 120, 60_000);
  if (!rate.allowed) {
    return jsonResponse(
      { error: 'RATE_LIMITED', message: 'Muitas requisições administrativas.' },
      429,
      { 'Retry-After': String(rate.retryAfterSec) },
    );
  }

  const auth = await authenticateAdminRequest(context.request, context.env);
  if (!auth.ok) {
    return adminAuthErrorResponse(auth);
  }

  const body = await readJsonBody<Partial<StoredTrafficSettings>>(context.request);
  if (!body || typeof body !== 'object') {
    return jsonResponse({ error: 'BAD_REQUEST', message: 'Configuração de tráfego inválida.' }, 400);
  }

  const traffic = await saveTrafficSettingsToKv(context.env, body);
  return jsonResponse({ ok: true, traffic });
};
