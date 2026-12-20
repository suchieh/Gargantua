import { defineConfig } from 'vite';

// base 使用相对路径，这样部署到 GitHub Pages 的子路径（/仓库名/）下也能正常加载资源
export default defineConfig({
  base: './',
  build: {
    target: 'es2020',
    outDir: 'dist',
  },
  server: {
    host: true,
  },
});
