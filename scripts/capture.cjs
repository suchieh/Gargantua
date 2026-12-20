// 用无头 Chromium（SwiftShader 软件渲染，不需要显卡）对几个典型视角截图，保存到 screenshots/。
//
// 用法：
//   1. npm run build && npx vite preview --port 4173      （另开一个终端保持运行）
//   2. npm run screenshots
//   首次使用需安装 Playwright：npm install --no-save playwright && npx playwright install chromium
//
// 可选环境变量：
//   BH_URL   页面地址，默认 http://localhost:4173/
//   BH_W/BH_H 截图尺寸，默认 960×540
//   BH_SPP   每像素采样数，默认 8
//   BH_DEBUG=1 同时输出调试视角（红移因子着色图等）
//   BH_ONLY  只渲染名字包含该字符串的视角
//   BH_OUT   输出目录，默认 screenshots/
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const BASE = process.env.BH_URL || 'http://localhost:4173/';
const W = parseInt(process.env.BH_W || '960', 10);
const H = parseInt(process.env.BH_H || '540', 10);
const SPP = parseInt(process.env.BH_SPP || '8', 10);
const OUT = process.env.BH_OUT || path.join(__dirname, '..', 'screenshots');

// 四个必选角度 + 几个用于检查物理效果的辅助视角
const SHOTS = [
  { name: '00-默认视角', q: {} },
  { name: '01-正面俯视', q: { incl: 4, azim: 90, dist: 30, fov: 55 } },
  { name: '02-侧视', q: { incl: 89.5, azim: 90, dist: 30, fov: 45 } },
  { name: '03-斜视', q: { incl: 75, azim: 90, dist: 26, fov: 52 } },
  { name: '04-近景', q: { incl: 83, azim: 70, dist: 15, fov: 62 } },
  { name: '05-仰视', q: { incl: 120, azim: 140, dist: 24, fov: 55 } },
  { name: '06-无吸积盘-星空透镜', q: { incl: 80, azim: 90, dist: 26, fov: 52, disk: 0 } },
  { name: '07-关闭多普勒对照', q: { incl: 75, azim: 90, dist: 26, fov: 52, doppler: 0 } },
  { name: '08-红移因子分布', q: { incl: 75, azim: 90, dist: 26, fov: 52, debug: 1 } },
  { name: '09-无泛光', q: { incl: 75, azim: 90, dist: 26, fov: 52, bloom: 0, sky: 0 }, debugOnly: true },
  { name: '10-无星空', q: { incl: 75, azim: 90, dist: 26, fov: 52, sky: 0 }, debugOnly: true },
];

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
  });
  const page = await browser.newPage({ viewport: { width: 480, height: 270 } });
  page.on('console', (m) => console.log('[页面]', m.type(), m.text()));
  page.on('pageerror', (e) => console.log('[页面错误]', e.message));

  for (const shot of SHOTS) {
    if (process.env.BH_ONLY && !shot.name.includes(process.env.BH_ONLY)) continue;
    if (shot.debugOnly && process.env.BH_DEBUG !== '1') continue;
    // 实时画面用最小分辨率，减轻软件渲染负担；截图走离线高质量路径
    const q = new URLSearchParams({ ui: '0', pause: '1', t: '300', w: '64', h: '36', ...shot.q });
    const url = BASE + '?' + q.toString();
    const t0 = Date.now();
    await page.goto(url);
    await page.waitForFunction(() => window.__bh && window.__bh.ready, null, { timeout: 120000 });
    const dataURL = await page.evaluate(
      ([w, h, spp]) => window.__bh.capture({ width: w, height: h, spp, bandHeight: 24 }),
      [W, H, SPP],
    );
    const file = path.join(OUT, shot.name + '.png');
    fs.writeFileSync(file, Buffer.from(dataURL.split(',')[1], 'base64'));
    console.log(`已保存 ${file}（${((Date.now() - t0) / 1000).toFixed(1)} 秒）`);
  }
  await browser.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
