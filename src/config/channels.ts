import type { PortalConfig, PortalMode } from '../types/portal';

export interface SchoolUnit {
  id: string;
  name: string;
  location?: string;
  lat?: number;
  lon?: number;
  timezone?: string;
}

export interface ChannelDefinition {
  id: string;
  name: string;
  mode: PortalMode;
  units: string[];
  rotateSeconds?: number;
}

export interface ScheduleSlot {
  channelId: string;
  startHour: string;
  endHour: string;
  weekdays: number[];
}

export interface ChannelDirectoryProvider {
  listUnits(): Promise<SchoolUnit[]>;
  listChannels(): Promise<ChannelDefinition[]>;
}

export const DEFAULT_UNITS: SchoolUnit[] = [
  {
    id: 'sp-norte',
    name: 'Unidade SP Norte',
    location: 'São Paulo',
    lat: -23.5505,
    lon: -46.6333,
    timezone: 'America/Sao_Paulo',
  },
  {
    id: 'rj-sul',
    name: 'Unidade RJ Sul',
    location: 'Rio de Janeiro',
    lat: -22.9068,
    lon: -43.1729,
    timezone: 'America/Sao_Paulo',
  },
  {
    id: 'bh-centro',
    name: 'Unidade BH Centro',
    location: 'Belo Horizonte',
    lat: -19.9167,
    lon: -43.9345,
    timezone: 'America/Sao_Paulo',
  },
  {
    id: 'poa-leste',
    name: 'Unidade POA Leste',
    location: 'Porto Alegre',
    lat: -30.0346,
    lon: -51.2177,
    timezone: 'America/Sao_Paulo',
  },
];

export const DEFAULT_CHANNELS: ChannelDefinition[] = [
  {
    id: 'portal-sp-norte--rj-sul',
    name: 'Ponte SP Norte ↔ RJ Sul',
    mode: 'mirror',
    units: ['sp-norte', 'rj-sul'],
  },
  {
    id: 'rede-patios',
    name: 'Grade de Pátios Escolares',
    mode: 'grid',
    units: ['sp-norte', 'rj-sul', 'bh-centro', 'poa-leste'],
    rotateSeconds: 0,
  },
  {
    id: 'rodizio-unidades',
    name: 'Rodízio Contínuo entre Unidades',
    mode: 'grid',
    units: ['sp-norte', 'rj-sul', 'bh-centro', 'poa-leste'],
    rotateSeconds: 45,
  },
];

export class StaticChannelDirectory implements ChannelDirectoryProvider {
  private readonly units: SchoolUnit[];
  private readonly channels: ChannelDefinition[];

  constructor(
    units: SchoolUnit[] = DEFAULT_UNITS,
    channels: ChannelDefinition[] = DEFAULT_CHANNELS,
  ) {
    this.units = units;
    this.channels = channels;
  }

  async listUnits(): Promise<SchoolUnit[]> {
    return this.units;
  }

  async listChannels(): Promise<ChannelDefinition[]> {
    return this.channels;
  }
}

export async function fetchChannelDirectory(auth?: {
  deviceId?: string;
  deviceToken?: string;
  accessKey?: string;
}): Promise<{
  units: SchoolUnit[];
  channels: ChannelDefinition[];
}> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 2500);

  try {
    const response = await fetch('/api/channels', {
      signal: controller.signal,
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        ...(auth?.accessKey ? { 'X-Portal-Key': auth.accessKey } : {}),
        ...(auth?.deviceId && auth?.deviceToken
          ? {
              'X-Device-Id': auth.deviceId,
              'X-Device-Token': auth.deviceToken,
            }
          : {}),
      },
    });
    if (!response.ok) {
      return { units: DEFAULT_UNITS, channels: DEFAULT_CHANNELS };
    }
    const data = (await response.json()) as {
      units?: SchoolUnit[];
      channels?: ChannelDefinition[];
    };
    return {
      units: Array.isArray(data.units) && data.units.length > 0 ? data.units : DEFAULT_UNITS,
      channels:
        Array.isArray(data.channels) && data.channels.length > 0
          ? data.channels
          : DEFAULT_CHANNELS,
    };
  } catch {
    return { units: DEFAULT_UNITS, channels: DEFAULT_CHANNELS };
  } finally {
    window.clearTimeout(timeout);
  }
}

export function sanitizeSlug(value: string, maxLen = 64, fallback = 'unidade'): string {
  const cleaned = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, maxLen);

  return cleaned || fallback;
}

export function formatUnitLabel(slug: string, units: SchoolUnit[] = DEFAULT_UNITS): string {
  const clean = sanitizeSlug(slug, 64, '');
  const matched = units.find((u) => u.id === clean);
  if (matched) {
    return matched.name;
  }

  return slug
    .trim()
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase()) || 'Unidade Escolar';
}

export function resolveRoomName(
  config: Pick<PortalConfig, 'unit' | 'peer' | 'channel' | 'mode'>,
): string {
  if (config.channel && config.channel.trim()) {
    return `portal-${sanitizeSlug(config.channel, 64, 'geral')}`;
  }

  if (config.mode === 'mirror' && config.peer && config.peer.trim()) {
    const pair = [
      sanitizeSlug(config.unit, 40, 'unidade-a'),
      sanitizeSlug(config.peer, 40, 'unidade-b'),
    ].sort();
    return `portal-${pair[0]}--${pair[1]}`;
  }

  return 'portal-principal';
}
