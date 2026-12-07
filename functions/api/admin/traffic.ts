import { type PortalEnv } from '../../_lib/env';
import { jsonResponse, readJsonBody } from '../../_lib/http';
import {
  getTrafficSettingsFromKv,
  saveTrafficSettingsToKv,
  verifyAdminRequest,
  type StoredTrafficSettings,
} from '../../_lib/kv-store';

export const onRequestGet: PagesFunction<PortalEnv> = async (context) => {
  if (!verifyAdminRequest(context.request, context.env)) {
    return jsonResponse({ error: 'UNAUTHORIZED', message: 'Senha de administrador inválida.' }, 401);
  }
  const traffic = await getTrafficSettingsFromKv(context.env);
  return jsonResponse({ traffic });
};

export const onRequestPut: PagesFunction<PortalEnv> = async (context) => {
  if (!verifyAdminRequest(context.request, context.env)) {
    return jsonResponse({ error: 'UNAUTHORIZED', message: 'Senha de administrador inválida.' }, 401);
  }

  const body = await readJsonBody<Partial<StoredTrafficSettings>>(context.request);
  if (!body || typeof body !== 'object') {
    return jsonResponse({ error: 'BAD_REQUEST', message: 'Configuração de tráfego inválida.' }, 400);
  }

  const traffic = await saveTrafficSettingsToKv(context.env, body);
  return jsonResponse({ ok: true, traffic });
};
