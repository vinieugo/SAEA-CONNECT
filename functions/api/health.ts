import {
  hasAnyAccessKey,
  parseUnitKeys,
  resolveActiveTransport,
  type PortalEnv,
} from '../_lib/env';
import { jsonResponse } from '../_lib/http';

export const onRequestGet: PagesFunction<PortalEnv> = async (context) => {
  const { env } = context;
  const corsRestricted = Boolean(
    env.PORTAL_ALLOWED_ORIGIN?.trim() && env.PORTAL_ALLOWED_ORIGIN.trim() !== '*',
  );
  const accessKeyEnabled = hasAnyAccessKey(env);
  const perUnitKeysEnabled = Object.keys(parseUnitKeys(env)).length > 0;

  return jsonResponse({
    ok: true,
    service: 'saea-school-portal',
    transport: resolveActiveTransport(env),
    corsRestricted,
    accessKeyEnabled,
    perUnitKeysEnabled,
    timestamp: new Date().toISOString(),
  });
};
