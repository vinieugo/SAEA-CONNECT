import { type PortalEnv } from '../../_lib/env';
import { jsonResponse, readJsonBody } from '../../_lib/http';
import {
  listUnitsFromKv,
  saveUnitsToKv,
  verifyAdminRequest,
  type StoredUnit,
} from '../../_lib/kv-store';

export const onRequestGet: PagesFunction<PortalEnv> = async (context) => {
  if (!verifyAdminRequest(context.request, context.env)) {
    return jsonResponse({ error: 'UNAUTHORIZED', message: 'Senha de administrador inválida.' }, 401);
  }
  const units = await listUnitsFromKv(context.env);
  return jsonResponse({ units });
};

export const onRequestPut: PagesFunction<PortalEnv> = async (context) => {
  if (!verifyAdminRequest(context.request, context.env)) {
    return jsonResponse({ error: 'UNAUTHORIZED', message: 'Senha de administrador inválida.' }, 401);
  }

  const body = await readJsonBody<{ units?: StoredUnit[] }>(context.request);
  if (!body || !Array.isArray(body.units) || body.units.length === 0) {
    return jsonResponse({ error: 'BAD_REQUEST', message: 'Lista de unidades inválida.' }, 400);
  }

  await saveUnitsToKv(context.env, body.units);
  const updated = await listUnitsFromKv(context.env);
  return jsonResponse({ ok: true, units: updated });
};
