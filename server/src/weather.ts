import type { FastifyBaseLogger } from 'fastify';
import { z } from 'zod';
import type { Config } from './config.js';

export type Weather = {
  available: boolean;
  stale: boolean;
  location: string;
  temperatureC: number | null;
  condition: string;
  humidity: number | null;
  windKph: number | null;
  pressureHpa: number | null;
  visibilityKm: number | null;
  isDay: boolean;
  updatedAt: string | null;
  reason?: string;
};

const CACHE_MS = 10 * 60 * 1000;
const TIMEOUT_MS = 6000;

// WMO weather interpretation codes used by Open-Meteo.
const CONDITIONS: Record<number, string> = {
  0: 'Clear sky', 1: 'Mainly clear', 2: 'Partly cloudy', 3: 'Overcast',
  45: 'Fog', 48: 'Rime fog',
  51: 'Light drizzle', 53: 'Drizzle', 55: 'Dense drizzle', 56: 'Freezing drizzle', 57: 'Freezing drizzle',
  61: 'Light rain', 63: 'Rain', 65: 'Heavy rain', 66: 'Freezing rain', 67: 'Freezing rain',
  71: 'Light snow', 73: 'Snow', 75: 'Heavy snow', 77: 'Snow grains',
  80: 'Rain showers', 81: 'Rain showers', 82: 'Violent showers', 85: 'Snow showers', 86: 'Snow showers',
  95: 'Thunderstorm', 96: 'Thunderstorm, hail', 99: 'Thunderstorm, hail',
};

const OpenMeteoResponse = z.object({
  current: z.object({
    temperature_2m: z.number().nullable().optional(),
    relative_humidity_2m: z.number().nullable().optional(),
    weather_code: z.number().nullable().optional(),
    wind_speed_10m: z.number().nullable().optional(),
    surface_pressure: z.number().nullable().optional(),
    visibility: z.number().nullable().optional(),
    is_day: z.number().nullable().optional(),
    time: z.string().optional(),
  }),
});

const round1 = (v: number | null | undefined) => (typeof v === 'number' ? Math.round(v * 10) / 10 : null);

export function createWeatherService(config: Config, log: FastifyBaseLogger) {
  let cache: { at: number; value: Weather } | null = null;
  let inflight: Promise<Weather> | null = null;

  const unavailable = (reason: string): Weather => ({
    available: false,
    stale: false,
    location: config.WEATHER_LOCATION,
    temperatureC: null,
    condition: 'Unavailable',
    humidity: null,
    windKph: null,
    pressureHpa: null,
    visibilityKm: null,
    isDay: true,
    updatedAt: null,
    reason,
  });

  async function fetchWeather(lat: number, lon: number): Promise<Weather> {
    const url = new URL('https://api.open-meteo.com/v1/forecast');
    url.searchParams.set('latitude', String(lat));
    url.searchParams.set('longitude', String(lon));
    url.searchParams.set(
      'current',
      'temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m,surface_pressure,visibility,is_day',
    );
    url.searchParams.set('wind_speed_unit', 'kmh');

    const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new Error(`Open-Meteo responded ${res.status}`);
    const { current } = OpenMeteoResponse.parse(await res.json());
    return {
      available: true,
      stale: false,
      location: config.WEATHER_LOCATION,
      temperatureC: round1(current.temperature_2m),
      condition: CONDITIONS[current.weather_code ?? -1] ?? 'Unknown',
      humidity: round1(current.relative_humidity_2m),
      windKph: round1(current.wind_speed_10m),
      pressureHpa: round1(current.surface_pressure),
      visibilityKm: typeof current.visibility === 'number' ? round1(current.visibility / 1000) : null,
      isDay: current.is_day !== 0,
      updatedAt: new Date().toISOString(),
    };
  }

  return {
    async get(): Promise<Weather> {
      const { WEATHER_LAT: lat, WEATHER_LON: lon } = config;
      if (lat === undefined || lon === undefined) {
        return unavailable('Set WEATHER_LAT and WEATHER_LON in server/.env');
      }
      if (cache && Date.now() - cache.at < CACHE_MS) return cache.value;
      inflight ??= fetchWeather(lat, lon)
        .then((value) => {
          cache = { at: Date.now(), value };
          return value;
        })
        .catch((err: Error) => {
          log.warn({ err: err.message }, 'weather fetch failed');
          // Serve the last good reading (marked stale) rather than nothing.
          if (cache) return { ...cache.value, stale: true };
          return unavailable('Weather service unreachable');
        })
        .finally(() => {
          inflight = null;
        });
      return inflight;
    },
  };
}
