import { defineConfig } from 'vite';

// На GitHub Pages сайт лежит в подкаталоге /<repo>/, поэтому базовый путь
// задаётся только для сборки. В разработке всё работает от корня.
export default defineConfig(({ command }) => ({
  base: command === 'build' ? '/dou-test-pilot/' : '/',
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
}));
