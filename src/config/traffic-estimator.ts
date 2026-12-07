import type { QualityPresetId, TrafficSettings } from '../types/portal';

export interface TrafficSimulationInput {
  screens: number;
  hoursPerDay: number;
  daysPerMonth: number;
  activePct: number;
}

export interface TrafficEstimateResult {
  totalHoursMonth: number;
  totalMinutesMonth: number;
  effectiveKbpsPerPeer: number;
  mbPerScreenHour: number;
  totalGbMonth: number;
  livekitPlanLabel: string;
  livekitUsdMonth: number;
  livekitMinutesWarning: boolean;
  cloudflareUsdMonth: number;
  baselineGbMonth: number;
  baselineLivekitUsdMonth: number;
  savingsPct: number;
  savingsUsdMonth: number;
}

const GRID_BITRATE_KBPS: Record<TrafficSettings['gridResolution'], number> = {
  '180p': 160,
  '360p': 380,
  '720p': 950,
};

const EXPANDED_BITRATE_KBPS: Record<QualityPresetId, number> = {
  eco: 450,
  balanced: 1200,
  hd: 2200,
};

const AMBIENT_BITRATE_KBPS: Record<TrafficSettings['ambientProfile'], number> = {
  ultra: 100,
  balanced: 250,
  smooth: 450,
};

const AUDIO_SPEECH_DTX_AVG_KBPS = 8;
const EXPANDED_FRACTION = 0.05;

export function parseHoursFromRange(range: string): number | null {
  const match = /^\s*(\d{2}):(\d{2})\s*-\s*(\d{2}):(\d{2})\s*$/.exec(range);
  if (!match) {
    return null;
  }
  const startMin = Number(match[1]) * 60 + Number(match[2]);
  const endMin = Number(match[3]) * 60 + Number(match[4]);
  if (
    !Number.isFinite(startMin) ||
    !Number.isFinite(endMin) ||
    startMin < 0 ||
    endMin > 1440 ||
    endMin <= startMin
  ) {
    return null;
  }
  const hours = (endMin - startMin) / 60;
  return Math.max(1, Math.min(24, Math.round(hours * 10) / 10));
}

function estimateLiveKitUsd(totalMinutes: number, totalGb: number): {
  planLabel: string;
  usd: number;
  minutesWarning: boolean;
} {
  if (totalMinutes <= 5_000 && totalGb <= 50) {
    return { planLabel: 'Build (Gratuito)', usd: 0, minutesWarning: false };
  }
  const extraGb = Math.max(0, totalGb - 250);
  const minutesWarning = totalMinutes > 150_000;
  const usd = 50 + extraGb * 0.12;
  return {
    planLabel: minutesWarning ? 'Ship/Scale (>150k min)' : 'Ship ($50 base)',
    usd,
    minutesWarning,
  };
}

export function calculateTrafficEstimate(
  settings: TrafficSettings,
  sim: TrafficSimulationInput,
): TrafficEstimateResult {
  const screens = Math.max(2, Math.min(50, Math.round(sim.screens)));
  const hoursPerDay = Math.max(1, Math.min(24, sim.hoursPerDay));
  const daysPerMonth = Math.max(1, Math.min(31, Math.round(sim.daysPerMonth)));
  const activeRatio = Math.max(0.05, Math.min(1, sim.activePct / 100));

  const maxCapKbps = EXPANDED_BITRATE_KBPS[settings.expandedQuality] ?? 1200;
  const gridKbps = Math.min(GRID_BITRATE_KBPS[settings.gridResolution] ?? 160, maxCapKbps);
  const idleKbps = settings.presenceAdaptive
    ? Math.min(AMBIENT_BITRATE_KBPS[settings.ambientProfile] ?? 100, gridKbps)
    : gridKbps;

  const avgGridVideoKbps = activeRatio * gridKbps + (1 - activeRatio) * idleKbps;
  const effectiveVideoKbps =
    (1 - EXPANDED_FRACTION) * avgGridVideoKbps + EXPANDED_FRACTION * maxCapKbps;
  const effectiveKbpsPerPeer = effectiveVideoKbps + AUDIO_SPEECH_DTX_AVG_KBPS;

  const peersPerScreen = Math.max(1, screens - 1);
  const totalHoursMonth = screens * hoursPerDay * daysPerMonth;
  const totalMinutesMonth = totalHoursMonth * 60;

  // Faturamento de rede usa GB decimal (1000^3 bytes = 8_000_000_000 bits)
  const gbPerScreenHour = (effectiveKbpsPerPeer * peersPerScreen * 3600) / 8 / 1_000_000;
  const mbPerScreenHour = gbPerScreenHour * 1000;
  const totalGbMonth = totalHoursMonth * gbPerScreenHour;

  const lk = estimateLiveKitUsd(totalMinutesMonth, totalGbMonth);
  const cloudflareUsdMonth = totalGbMonth * 0.05;

  // Baseline sem otimizacoes: 720p continuo (950 kbps video + 24 kbps audio) sem reducao por presenca
  const baselineKbpsPerPeer = 950 + 24;
  const baselineGbMonth =
    totalHoursMonth * ((baselineKbpsPerPeer * peersPerScreen * 3600) / 8 / 1_000_000);
  const baselineLk = estimateLiveKitUsd(totalMinutesMonth, baselineGbMonth);

  const savingsPct =
    baselineGbMonth > 0
      ? Math.max(0, Math.round(((baselineGbMonth - totalGbMonth) / baselineGbMonth) * 100))
      : 0;
  const savingsUsdMonth = Math.max(0, baselineLk.usd - lk.usd);

  return {
    totalHoursMonth,
    totalMinutesMonth,
    effectiveKbpsPerPeer,
    mbPerScreenHour,
    totalGbMonth,
    livekitPlanLabel: lk.planLabel,
    livekitUsdMonth: lk.usd,
    livekitMinutesWarning: lk.minutesWarning,
    cloudflareUsdMonth,
    baselineGbMonth,
    baselineLivekitUsdMonth: baselineLk.usd,
    savingsPct,
    savingsUsdMonth,
  };
}
