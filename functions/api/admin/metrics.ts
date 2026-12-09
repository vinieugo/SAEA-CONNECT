import { adminAuthErrorResponse, authenticateAdminRequest } from '../../_lib/admin-auth';
import { type PortalEnv } from '../../_lib/env';
import { jsonResponse } from '../../_lib/http';
import { getDailyTrafficMetricsFromKv } from '../../_lib/kv-store';
import { checkRateLimit, getClientIp } from '../../_lib/rate-limit';

function isValidMetricsDate(dateStr: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    return false;
  }
  const parsedMs = Date.parse(`${dateStr}T12:00:00Z`);
  if (!Number.isFinite(parsedMs)) {
    return false;
  }
  const now = Date.now();
  const minMs = now - 30 * 86_400_000;
  const maxMs = now + 2 * 86_400_000;
  return parsedMs >= minMs && parsedMs <= maxMs;
}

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

  const url = new URL(context.request.url);
  const rawDate = url.searchParams.get('date')?.trim();
  if (rawDate && !isValidMetricsDate(rawDate)) {
    return jsonResponse(
      { error: 'BAD_REQUEST', message: 'Data de métricas inválida.' },
      400,
    );
  }

  const metrics = await getDailyTrafficMetricsFromKv(context.env, rawDate);
  return jsonResponse({ metrics });
};
