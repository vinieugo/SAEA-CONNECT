import { type PortalEnv } from '../_lib/env';
import { jsonResponse } from '../_lib/http';

export const onRequestGet: PagesFunction<PortalEnv> = async () => {
  return jsonResponse({
    ok: true,
    service: 'saea-school-portal',
    timestamp: new Date().toISOString(),
  });
};
