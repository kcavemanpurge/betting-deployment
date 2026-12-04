import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  base: '/admin/react/',
  publicDir: false,
  define: {
    'process.env.NODE_ENV': JSON.stringify('production')
  },
  plugins: [react(), tailwindcss()],
  build: {
    outDir: path.resolve(root, 'public/admin/react'),
    emptyOutDir: true,
    cssCodeSplit: false,
    lib: {
      entry: path.resolve(root, 'src/admin/main.jsx'),
      formats: ['es'],
      fileName: () => 'admin.js',
      cssFileName: 'admin'
    },
    rollupOptions: {
      output: {
        inlineDynamicImports: true
      }
    }
  }
});
