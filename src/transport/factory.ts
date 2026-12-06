import type {
  PortalConfig,
  ResolvedTransport,
  ServerPublicConfig,
} from '../types/portal';
import type { PortalTransport, TransportEvents } from './types';

const FALLBACK_SERVER_CONFIG: ServerPublicConfig = {
  transport: 'local',
  configuredTransport: 'auto',
  livekitConfigured: false,
  cloudflareSfuConfigured: false,
  defaultQuality: 'balanced',
  requiresAccessKey: false,
  corsRestricted: false,
  accessKeyEnabled: false,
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
      corsRestricted: Boolean(parsed.corsRestricted),
      accessKeyEnabled: Boolean(parsed.accessKeyEnabled ?? parsed.requiresAccessKey),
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

export async function createPortalTransport(
  config: PortalConfig,
  serverConfig: ServerPublicConfig,
  events: TransportEvents,
): Promise<PortalTransport> {
  const target = resolveTransportKind(config, serverConfig);

  if (target === 'livekit') {
    const { LiveKitTransport } = await import('./livekit-transport');
    return new LiveKitTransport(events);
  }

  if (target === 'cloudflare') {
    const { CloudflareSfuTransport } = await import('./cloudflare-sfu-transport');
    return new CloudflareSfuTransport(
      events,
      serverConfig.iceServers,
      serverConfig.cfSignalingWsUrl,
    );
  }

  const { LocalWebRtcTransport } = await import('./local-webrtc-transport');
  return new LocalWebRtcTransport(events, serverConfig.iceServers);
}
