import { type PortalEnv } from '../../_lib/env';
import { jsonResponse } from '../../_lib/http';
import {
  getDailyTrafficMetricsFromKv,
  verifyAdminRequest,
} from '../../_lib/kv-store';

export const onRequestGet: PagesFunction<PortalEnv> = async (context) => {
  if (!verifyAdminRequest(context.request, context.env)) {
    return jsonResponse({ error: 'UNAUTHORIZED', message: 'Senha de administrador inválida.' }, 401);
  }

  const url = new URL(context.request.url);
  const date = url.searchParams.get('date') ?? undefined;
  const metrics = await getDailyTrafficMetricsFromKv(context.env, date);

  return jsonResponse({ metrics });
};
