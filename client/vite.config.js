import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { defineConfig } from 'vite';

const rootDir = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  base: './',
  build: {
    rollupOptions: {
      input: {
        index: resolve(rootDir, 'index.html'),
        viewer: resolve(rootDir, 'viewer.html'),
        lexicon: resolve(rootDir, 'lexicon.html'),
      },
    },
  },
});
