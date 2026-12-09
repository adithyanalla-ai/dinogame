import { defineConfig } from 'vite';

// Relative base so the build works on Vercel, GitHub Pages sub-paths and from any static host.
export default defineConfig({
  base: './',
  build: { outDir: 'dist', assetsInlineLimit: 0, sourcemap: false },
  server: { host: true, port: 5173 },
  preview: { host: true, port: 4173 }
});
