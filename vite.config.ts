import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    outDir: 'dist',
    target: 'es2022',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: {
          livekit: ['livekit-client'],
        },
      },
    },
  },
  server: {
    port: 5173,
    strictPort: false,
  },
});
