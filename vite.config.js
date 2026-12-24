import { defineConfig } from 'vite';

// 额外产出一个把脚本和样式都内联进去的 Gargantua.html：双击即可离线打开
const singleFile = {
  name: 'single-file',
  enforce: 'post',
  generateBundle(_, bundle) {
    const files = Object.values(bundle);
    const js = files.filter((f) => f.type === 'chunk'), css = files.filter((f) => f.fileName.endsWith('.css'));
    const html = files.find((f) => f.fileName === 'index.html');
    if (js.length !== 1) this.error('单文件构建要求只有一个脚本块，现在有 ' + js.length + ' 个');
    const code = js[0].code.replace(/<\/script/g, '<\\/script');
    const source = String(html.source)
      .replace(/<script type="module"[^>]*><\/script>\s*/, '')
      .replace(/<link rel="stylesheet"[^>]*>\s*/g, '')
      .replace('</head>', () => `<style>${css.map((f) => f.source).join('\n')}</style>\n  </head>`)
      .replace('</body>', () => `<script type="module">${code}</script>\n  </body>`);
    this.emitFile({ type: 'asset', fileName: 'Gargantua.html', source });
  },
};

// base 使用相对路径，这样部署到 GitHub Pages 的子路径（/仓库名/）下也能正常加载资源
export default defineConfig({
  base: './',
  plugins: [singleFile],
  build: { target: 'es2022', outDir: 'dist' },
  server: { host: true },
});
