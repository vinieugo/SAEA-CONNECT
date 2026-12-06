import type { SchoolUnit } from '../config/channels';

export interface UnitWeatherInfo {
  icon: string;
  tempC: number;
  label: string;
  fetchedAt: number;
}

const CACHE_TTL_MS = 30 * 60 * 1000;
const weatherCache = new Map<string, UnitWeatherInfo>();

function weatherCodeToIcon(code: number): string {
  if (code === 0) return '☀️';
  if (code <= 2) return '⛅';
  if (code === 3) return '☁️';
  if (code === 45 || code === 48) return '🌫️';
  if (code >= 51 && code <= 67) return '🌧️';
  if (code >= 71 && code <= 77) return '❄️';
  if (code >= 80 && code <= 82) return '🌦️';
  if (code >= 95) return '⛈️';
  return '🌤️';
}

export async function fetchUnitWeather(
  unit: SchoolUnit | undefined,
): Promise<UnitWeatherInfo | null> {
  if (!unit || typeof unit.lat !== 'number' || typeof unit.lon !== 'number') {
    return null;
  }

  const cached = weatherCache.get(unit.id);
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return cached;
  }

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 3500);

  try {
    const url =
      `https://api.open-meteo.com/v1/forecast` +
      `?latitude=${encodeURIComponent(String(unit.lat))}` +
      `&longitude=${encodeURIComponent(String(unit.lon))}` +
      `&current=temperature_2m,weather_code&timezone=auto`;

    const resp = await fetch(url, { signal: controller.signal });
    if (!resp.ok) {
      return cached ?? null;
    }

    const data = (await resp.json()) as {
      current?: { temperature_2m?: number; weather_code?: number };
    };
    const temp = data.current?.temperature_2m;
    const code = data.current?.weather_code ?? 0;

    if (typeof temp !== 'number' || !Number.isFinite(temp)) {
      return cached ?? null;
    }

    const rounded = Math.round(temp);
    const icon = weatherCodeToIcon(code);
    const cityPart = unit.location ? ` · ${unit.location}` : '';
    const info: UnitWeatherInfo = {
      icon,
      tempC: rounded,
      label: `${icon} ${rounded}°C${cityPart}`,
      fetchedAt: Date.now(),
    };
    weatherCache.set(unit.id, info);
    return info;
  } catch {
    return cached ?? null;
  } finally {
    window.clearTimeout(timer);
  }
}
