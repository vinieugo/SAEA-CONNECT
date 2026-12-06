import {
  hasAnyAccessKey,
  hasCloudflareSfuConfig,
  hasLiveKitConfig,
  parseUnitKeys,
  resolveActiveTransport,
  resolveConfiguredTransport,
  resolveDefaultQuality,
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
    transport: resolveActiveTransport(env),
    configuredTransport: resolveConfiguredTransport(env),
    livekitConfigured: hasLiveKitConfig(env),
    cloudflareSfuConfigured: hasCloudflareSfuConfig(env),
    defaultQuality: resolveDefaultQuality(env),
    requiresAccessKey: accessKeyEnabled,
    corsRestricted,
    accessKeyEnabled,
    perUnitKeysEnabled,
    iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }],
    cfSignalingWsUrl: env.CF_SFU_SIGNALING_WS_URL?.trim() || null,
  });
};
