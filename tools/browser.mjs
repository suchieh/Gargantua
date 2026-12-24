// 用本机安装的 Chrome（有窗口、真实显卡）打开页面，并确认不是软件渲染。
// 设置环境变量 G_CDP / G_URL 时复用一个常驻的浏览器与开发服务器（见 tools/daemon.mjs），省去每次启动。
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

export async function open({ width = 1920, height = 1080, query = '', channel = 'chrome', url } = {}) {
  let server = null, shared = null;
  if (process.env.G_CDP) {
    shared = await chromium.connectOverCDP(process.env.G_CDP);
    url = process.env.G_URL;
  }
  if (!url) {
    server = await createServer({ server: { port: 0, host: '127.0.0.1' }, logLevel: 'error' });
    await server.listen();
    url = `http://127.0.0.1:${server.httpServer.address().port}/`;
  }
  const browser = shared || await chromium.launch({
    channel, headless: false,
    args: ['--ignore-gpu-blocklist', '--force_high_performance_gpu', '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--window-position=0,0', '--hide-scrollbars'],
  });
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) console.log(`[页面 ${m.type()}]`, m.text().slice(0, 1500)); });
  page.on('pageerror', (e) => console.log('[页面错误]', e.message.slice(0, 1500)));
  await page.goto(url + query);
  await page.waitForFunction(() => window.__g && window.__g.ready, null, { timeout: 60000 });
  const gpu = await page.evaluate(() => window.__g.R.gpuName);
  if (/swiftshader|llvmpipe|software|basic render/i.test(gpu)) { await ctx.close(); if (!shared) await browser.close(); throw new Error('检测到软件渲染，截图无效：' + gpu); }
  return { page, gpu, url, close: async () => { await ctx.close(); if (shared) { await shared.close(); return; } await browser.close(); if (server) await server.close(); } };
}
