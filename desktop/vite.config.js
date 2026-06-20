import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Vite собирает только рендер-процесс (renderer) — React-фронтенд
// Главный процесс (main.js / preload.js) — это чистый Node, через Vite не проходит
export default defineConfig({
  plugins: [react()],
  root: '.',
  base: './',
  build: {
    outDir: 'dist-renderer',
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    strictPort: true,
  },
});
