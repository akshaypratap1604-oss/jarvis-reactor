import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 127.0.0.1 rather than localhost: Node may resolve localhost to ::1 while the API binds IPv4.
const API_TARGET = 'http://127.0.0.1:3001';

export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      output: { manualChunks: { three: ['three'], react: ['react', 'react-dom', 'react-router-dom'] } },
    },
  },
  server: {
    port: 5173,
    strictPort: true,
    open: false,
    // The API has its own watcher; watching server/ also hits locked browser-profile files (EBUSY crash).
    watch: { ignored: ['**/server/**'] },
    proxy: {
      '/api/': { target: API_TARGET }, // trailing slash: the /api-keys page is not an API call
      '/ws': { target: API_TARGET, ws: true },
    },
  },
});
