import { adminAuthErrorResponse, authenticateAdminRequest } from '../../_lib/admin-auth';
import { type PortalEnv } from '../../_lib/env';
import { jsonResponse, readJsonBody } from '../../_lib/http';
import {
  listUnitsFromKv,
  saveUnitsToKv,
  type StoredUnit,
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
  const units = await listUnitsFromKv(context.env);
  return jsonResponse({ units });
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

  const body = await readJsonBody<{ units?: StoredUnit[] }>(context.request, 65_536);
  if (
    !body ||
    !Array.isArray(body.units) ||
    body.units.length === 0 ||
    body.units.length > 200
  ) {
    return jsonResponse({ error: 'BAD_REQUEST', message: 'Lista de unidades inválida.' }, 400);
  }

  await saveUnitsToKv(context.env, body.units);
  const updated = await listUnitsFromKv(context.env);
  return jsonResponse({ ok: true, units: updated });
};
