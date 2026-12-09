import type {
  AmbientProfileMode,
  QualityPresetId,
  TrafficSettings,
} from '../types/portal';

export type SimulcastLayerKey = 'h180' | 'h360' | 'h720' | 'h1080';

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
    width: 768,
    height: 432,
    frameRate: 15,
    maxBitrate: 500_000,
    simulcastLayers: ['h180', 'h360'],
  },
  balanced: {
    id: 'balanced',
    label: 'Equilibrado (720p · 24 fps)',
    description: 'Recomendado para telas Horion A e mini PCs Windows',
    width: 1280,
    height: 720,
    frameRate: 24,
    maxBitrate: 1_500_000,
    simulcastLayers: ['h180', 'h360', 'h720'],
  },
  hd: {
    id: 'hd',
    label: 'HD (1080p · 30 fps)',
    description: 'Máxima definição em redes com boa banda simétrica',
    width: 1920,
    height: 1080,
    frameRate: 30,
    maxBitrate: 2_800_000,
    simulcastLayers: ['h180', 'h360', 'h720', 'h1080'],
  },
};

export const DEFAULT_TRAFFIC_SETTINGS: TrafficSettings = {
  gridResolution: '180p',
  expandedQuality: 'balanced',
  presenceAdaptive: true,
  ambientProfile: 'ultra',
  defaultActiveHours: '07:00-18:00',
  dailyNotice: '',
  micPolicy: 'user',
  version: 1,
  updatedAt: 0,
};

export interface AmbientProfileSpec {
  maxBitrate: number;
  maxFramerate: number;
  scaleResolutionDownBy: number;
  label: string;
}

export const AMBIENT_PROFILES: Record<AmbientProfileMode, AmbientProfileSpec> = {
  ultra: {
    maxBitrate: 150_000,
    maxFramerate: 5,
    scaleResolutionDownBy: 2,
    label: 'Econômico (5 fps · 150 kbps)',
  },
  balanced: {
    maxBitrate: 250_000,
    maxFramerate: 5,
    scaleResolutionDownBy: 2,
    label: 'Moderado (5 fps · 250 kbps)',
  },
  smooth: {
    maxBitrate: 450_000,
    maxFramerate: 10,
    scaleResolutionDownBy: 1,
    label: 'Fluido (10 fps · 450 kbps)',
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
