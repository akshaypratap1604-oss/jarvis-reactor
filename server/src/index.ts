import { buildApp } from './app.js';
import { loadConfig } from './config.js';

const config = loadConfig();
const app = await buildApp(config);

app.log.info(
  {
    chat: process.env.GEMINI_API_KEY?.trim()
      ? `gemini (${config.GEMINI_MODEL ?? 'default model'})`
      : 'gemini key not in env (a key saved in the API KEYS panel still works; otherwise mock replies)',
    driveDir: config.driveDir,
    weather: config.WEATHER_LAT !== undefined ? config.WEATHER_LOCATION : 'not configured',
  },
  'jarvis server config',
);

// A stray async error (for example a cloud call that fails after its request has ended) must never
// take the whole assistant down: log it and keep serving.
process.on('unhandledRejection', (reason) => app.log.error({ err: reason }, 'unhandled rejection (server kept running)'));

const shutdown = async (signal: string) => {
  app.log.info({ signal }, 'shutting down');
  await app.close();
  process.exit(0);
};
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

try {
  await app.listen({ port: config.PORT, host: config.HOST });
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
