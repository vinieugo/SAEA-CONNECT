import {
  hasCloudflareSfuConfig,
  hasLiveKitConfig,
  resolveActiveTransport,
  resolveConfiguredTransport,
  resolveDefaultQuality,
  type PortalEnv,
} from '../_lib/env';
import { jsonResponse } from '../_lib/http';

export const onRequestGet: PagesFunction<PortalEnv> = async (context) => {
  const { env } = context;

  return jsonResponse({
    transport: resolveActiveTransport(env),
    configuredTransport: resolveConfiguredTransport(env),
    livekitConfigured: hasLiveKitConfig(env),
    cloudflareSfuConfigured: hasCloudflareSfuConfig(env),
    defaultQuality: resolveDefaultQuality(env),
    requiresAccessKey: Boolean(env.PORTAL_ACCESS_KEY?.trim()),
    iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }],
    cfSignalingWsUrl: env.CF_SFU_SIGNALING_WS_URL?.trim() || null,
  });
};
