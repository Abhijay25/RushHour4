import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      '/api/traffic': {
        target: 'http://127.0.0.1:8000',
        changeOrigin: true,
      },
      '/api/analyze': {
        target: 'http://127.0.0.1:8000',
        changeOrigin: true,
      },
      '/api/health': {
        target: 'http://127.0.0.1:8000',
        changeOrigin: true,
      },
      '/api': {
        target: 'http://127.0.0.1:8080',
        changeOrigin: true,
      },
    },
  },
});
