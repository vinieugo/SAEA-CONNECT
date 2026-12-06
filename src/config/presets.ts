import type { QualityPresetId } from '../types/portal';

export type SimulcastLayerKey = 'h360' | 'h720' | 'h1080';

export interface QualityPreset {
  id: QualityPresetId;
  label: string;
  description: string;
  width: number;
  height: number;
  frameRate: number;
  maxBitrate: number;
  simulcastLayers: SimulcastLayerKey[];
}

export const QUALITY_PRESETS: Record<QualityPresetId, QualityPreset> = {
  eco: {
    id: 'eco',
    label: 'Eco (480p · 15 fps)',
    description: 'Consumo mínimo de CPU e banda para links restritos',
    width: 854,
    height: 480,
    frameRate: 15,
    maxBitrate: 500_000,
    simulcastLayers: ['h360'],
  },
  balanced: {
    id: 'balanced',
    label: 'Equilibrado (720p · 24 fps)',
    description: 'Recomendado para telas Horion A e mini PCs Windows',
    width: 1280,
    height: 720,
    frameRate: 24,
    maxBitrate: 1_200_000,
    simulcastLayers: ['h360', 'h720'],
  },
  hd: {
    id: 'hd',
    label: 'HD (1080p · 24 fps)',
    description: 'Máxima definição em redes com boa banda simétrica',
    width: 1920,
    height: 1080,
    frameRate: 24,
    maxBitrate: 2_200_000,
    simulcastLayers: ['h360', 'h720', 'h1080'],
  },
};

export const AUDIO_CONSTRAINTS: MediaTrackConstraints = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
  channelCount: 1,
};

export function getQualityPreset(id: QualityPresetId): QualityPreset {
  return QUALITY_PRESETS[id] ?? QUALITY_PRESETS.balanced;
}
