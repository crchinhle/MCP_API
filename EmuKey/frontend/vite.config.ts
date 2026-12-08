import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode }) => ({
  plugins: [react()],
  build: {
    rolldownOptions: {
      output: {
        manualChunks(id: string) {
          const normalized = id.replace(/\\/g, '/');
          if (!normalized.includes('/node_modules/')) return undefined;
          if (normalized.includes('/node_modules/@ant-design/icons')) {
            return 'vendor-antd-icons';
          }
          if (
            normalized.includes('/node_modules/antd/') ||
            normalized.includes('/node_modules/@ant-design/') ||
            normalized.includes('/node_modules/rc-') ||
            normalized.includes('/node_modules/@rc-component/')
          ) {
            return 'vendor-antd';
          }
          if (
            normalized.includes('/node_modules/react/') ||
            normalized.includes('/node_modules/react-dom/') ||
            normalized.includes('/node_modules/scheduler/') ||
            normalized.includes('/node_modules/react-router')
          ) {
            return 'vendor-react';
          }
          if (normalized.includes('/node_modules/@tanstack/')) {
            return 'vendor-query';
          }
          return undefined;
        },
      },
    },
  },
  server: {
    proxy: {
      '/api': {
        target: loadEnv(mode, process.cwd(), 'EMUKEY_DEV_API_ORIGIN').EMUKEY_DEV_API_ORIGIN || 'http://localhost:3000',
        changeOrigin: true,
      },
    },
  },
}));
