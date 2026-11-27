import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const apiTarget = process.env.VITE_API_TARGET ?? 'http://localhost:4000';
const wsTarget = process.env.VITE_WS_TARGET ?? apiTarget.replace(/^http/, 'ws');

const proxyConfig = {
  '/api': {
    target: apiTarget,
    changeOrigin: true,
  },
  '/ws': {
    target: wsTarget,
    ws: true,
    changeOrigin: true,
  },
};

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: proxyConfig,
  },
  preview: {
    port: 5173,
    strictPort: true,
    proxy: proxyConfig,
  },
});
