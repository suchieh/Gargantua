// 常驻的开发服务器 + Chrome：node tools/daemon.mjs
// 之后设置 G_CDP=http://127.0.0.1:9333 G_URL=http://127.0.0.1:5199/ 再运行其他工具
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
const server = await createServer({ server: { port: 5199, strictPort: true, host: '127.0.0.1', hmr: false }, logLevel: 'error' });
await server.listen();
await chromium.launch({
  channel: 'chrome', headless: false,
  args: ['--remote-debugging-port=9333', '--ignore-gpu-blocklist', '--force_high_performance_gpu', '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--window-position=0,0', '--hide-scrollbars'],
});
console.log('就绪');
await new Promise(() => {});
