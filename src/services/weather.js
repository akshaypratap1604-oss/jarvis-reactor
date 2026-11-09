import { api } from '../lib/api';
import { MOCK_WEATHER } from '../data/mock.js';

/**
 * Current weather for the dashboard.
 *
 * Reads GET /api/weather (Open-Meteo on the server, cached 10 minutes, location from
 * WEATHER_LAT / WEATHER_LON / WEATHER_LOCATION in server/.env). Falls back to
 * MOCK_WEATHER when the backend is offline.
 *
 * TODO: To use another provider, change the server's weather module (server/src/weather.ts)
 * and keep this return shape.
 *
 * @param {AbortSignal} [signal]
 * @returns {Promise<import('../lib/api').Weather & { source: 'live' | 'mock' }>}
 */
export async function getWeather(signal) {
  try {
    return { ...(await api.weather(signal)), source: 'live' };
  } catch (err) {
    if (signal?.aborted) throw err;
    return { ...MOCK_WEATHER, source: 'mock' };
  }
}
