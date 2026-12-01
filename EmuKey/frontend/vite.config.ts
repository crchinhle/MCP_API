import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode }) => ({
  plugins: [react()],
  server: {
    proxy: {
      '/api': {
        target: loadEnv(mode, process.cwd(), 'EMUKEY_DEV_API_ORIGIN').EMUKEY_DEV_API_ORIGIN || 'http://localhost:3000',
        changeOrigin: true,
      },
    },
  },
}));
