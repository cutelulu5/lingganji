import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  base: './',
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  build: { target: 'chrome89', assetsInlineLimit: 4096, modulePreload: false, chunkSizeWarningLimit: 800 },
});
