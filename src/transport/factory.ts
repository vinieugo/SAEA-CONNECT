import type {
  PortalConfig,
  ResolvedTransport,
  ServerPublicConfig,
} from '../types/portal';
import { CloudflareSfuTransport } from './cloudflare-sfu-transport';
import { LiveKitTransport } from './livekit-transport';
import { LocalWebRtcTransport } from './local-webrtc-transport';
import type { PortalTransport, TransportEvents } from './types';

const FALLBACK_SERVER_CONFIG: ServerPublicConfig = {
  transport: 'local',
  configuredTransport: 'auto',
  livekitConfigured: false,
  cloudflareSfuConfigured: false,
  defaultQuality: 'balanced',
  requiresAccessKey: false,
  iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }],
  cfSignalingWsUrl: null,
};

export async function fetchServerConfig(): Promise<ServerPublicConfig> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 3000);

  try {
    const response = await fetch('/api/config', {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) {
      return FALLBACK_SERVER_CONFIG;
    }
    const parsed = (await response.json()) as Partial<ServerPublicConfig>;
    return {
      transport: parsed.transport ?? 'local',
      configuredTransport: parsed.configuredTransport ?? 'auto',
      livekitConfigured: Boolean(parsed.livekitConfigured),
      cloudflareSfuConfigured: Boolean(parsed.cloudflareSfuConfigured),
      defaultQuality: parsed.defaultQuality ?? 'balanced',
      requiresAccessKey: Boolean(parsed.requiresAccessKey),
      iceServers:
        Array.isArray(parsed.iceServers) && parsed.iceServers.length > 0
          ? parsed.iceServers
          : FALLBACK_SERVER_CONFIG.iceServers,
      cfSignalingWsUrl: parsed.cfSignalingWsUrl ?? null,
    };
  } catch {
    return FALLBACK_SERVER_CONFIG;
  } finally {
    window.clearTimeout(timer);
  }
}

export function resolveTransportKind(
  config: PortalConfig,
  serverConfig: ServerPublicConfig,
): ResolvedTransport {
  if (config.transport !== 'auto') {
    return config.transport;
  }
  return serverConfig.transport;
}

export function createPortalTransport(
  config: PortalConfig,
  serverConfig: ServerPublicConfig,
  events: TransportEvents,
): PortalTransport {
  const target = resolveTransportKind(config, serverConfig);

  if (target === 'livekit') {
    return new LiveKitTransport(events);
  }

  if (target === 'cloudflare') {
    return new CloudflareSfuTransport(
      events,
      serverConfig.iceServers,
      serverConfig.cfSignalingWsUrl,
    );
  }

  return new LocalWebRtcTransport(events, serverConfig.iceServers);
}
