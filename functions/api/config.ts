import {
  resolveActiveTransport,
  resolveDefaultQuality,
  type PortalEnv,
} from '../_lib/env';
import { jsonResponse } from '../_lib/http';

export const onRequestGet: PagesFunction<PortalEnv> = async (context) => {
  const { env } = context;
  const activeTransport = resolveActiveTransport(env);

  return jsonResponse({
    transport: activeTransport,
    defaultQuality: resolveDefaultQuality(env),
    requiresAccessKey: activeTransport !== 'local',
    iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }],
    cfSignalingWsUrl:
      activeTransport === 'cloudflare'
        ? (env.CF_SFU_SIGNALING_WS_URL?.trim() || null)
        : null,
  });
};
