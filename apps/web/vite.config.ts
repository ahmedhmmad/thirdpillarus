import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  server: { proxy: { '/api': 'http://localhost:3000' } },
  build: {
    target: 'es2022',
    rollupOptions: {
      // Three pages: the staff app, the public digital ID (CloudFront serves /id as id.html) and the public application form (/apply/* as apply.html); neither public page has staff code.
      input: { index: resolve(__dirname, 'index.html'), id: resolve(__dirname, 'id.html'), apply: resolve(__dirname, 'apply.html') },
      output: {
        // React is shared by both pages: one named chunk so each page's size can be counted (scripts/size-public.mjs, .size-limit.json).
        manualChunks: (file) => (/[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(file) ? 'react' : undefined),
      },
    },
  },
});
