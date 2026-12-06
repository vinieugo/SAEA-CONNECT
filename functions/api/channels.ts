import { type PortalEnv } from '../_lib/env';
import { jsonResponse } from '../_lib/http';

interface ChannelCatalogPayload {
  units: Array<{ id: string; name: string; location?: string }>;
  channels: Array<{
    id: string;
    name: string;
    mode: 'mirror' | 'grid';
    units: string[];
    rotateSeconds?: number;
  }>;
}

const DEFAULT_CATALOG: ChannelCatalogPayload = {
  units: [
    { id: 'sp-norte', name: 'Unidade SP Norte', location: 'São Paulo' },
    { id: 'rj-sul', name: 'Unidade RJ Sul', location: 'Rio de Janeiro' },
    { id: 'bh-centro', name: 'Unidade BH Centro', location: 'Belo Horizonte' },
    { id: 'poa-leste', name: 'Unidade POA Leste', location: 'Porto Alegre' },
  ],
  channels: [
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
  ],
};

/**
 * Ponto modular de integração futura:
 * Para escalar para agendamento automático de canais entre turmas/unidades,
 * substitua ou complemente a leitura abaixo usando Cloudflare KV (`env.PORTAL_KV`)
 * ou Cloudflare D1 (`env.PORTAL_DB`), mantendo exatamente este contrato JSON.
 */
export const onRequestGet: PagesFunction<PortalEnv> = async (context) => {
  const rawJson = context.env.PORTAL_CHANNELS_JSON?.trim();

  if (rawJson) {
    try {
      const parsed = JSON.parse(rawJson) as Partial<ChannelCatalogPayload>;
      return jsonResponse({
        source: 'env',
        units: Array.isArray(parsed.units) ? parsed.units : DEFAULT_CATALOG.units,
        channels: Array.isArray(parsed.channels) ? parsed.channels : DEFAULT_CATALOG.channels,
      });
    } catch {
      return jsonResponse({
        source: 'default-fallback',
        warning: 'PORTAL_CHANNELS_JSON inválido; usando catálogo padrão.',
        ...DEFAULT_CATALOG,
      });
    }
  }

  return jsonResponse({
    source: 'default',
    ...DEFAULT_CATALOG,
  });
};
