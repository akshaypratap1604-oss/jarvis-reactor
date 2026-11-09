import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig, SERVER_ROOT } from '../src/config.js';

const hasDist = fs.existsSync(path.resolve(SERVER_ROOT, '..', 'dist', 'index.html'));

// Needs `npm run build` first; skipped otherwise.
describe.skipIf(!hasDist)('production mode', () => {
  it('serves the SPA for app routes and JSON 404s for unknown API routes', async () => {
    const app = await buildApp(loadConfig({ NODE_ENV: 'production', LOG_LEVEL: 'silent', DB_FILE: ':memory:' }));
    try {
      const page = await app.inject({ url: '/dashboard' });
      expect(page.statusCode).toBe(200);
      expect(page.headers['content-type']).toContain('text/html');

      const api = await app.inject({ url: '/api/nope' });
      expect(api.statusCode).toBe(404);
      expect(api.json().error.code).toBe('NOT_FOUND');

      expect((await app.inject({ method: 'POST', url: '/dashboard' })).statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });
});
