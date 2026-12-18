import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  server: { proxy: { '/api': 'http://localhost:3000' } },
  build: {
    target: 'es2022',
    rollupOptions: {
      // Two pages: the staff app, and the public digital ID (no staff code; CloudFront serves /id as id.html).
      input: { index: resolve(__dirname, 'index.html'), id: resolve(__dirname, 'id.html') },
      output: {
        // React is shared by both pages: one named chunk so each page's size can be counted (scripts/size-public.mjs, .size-limit.json).
        manualChunks: (file) => (/[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(file) ? 'react' : undefined),
      },
    },
  },
});
