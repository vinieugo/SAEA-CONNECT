import { buildClearAdminCookie } from '../../_lib/admin-auth';
import type { PortalEnv } from '../../_lib/env';
import { jsonResponse } from '../../_lib/http';

export const onRequestPost: PagesFunction<PortalEnv> = async (context) => {
  return jsonResponse(
    { ok: true },
    200,
    { 'Set-Cookie': buildClearAdminCookie(context.request) },
  );
};
