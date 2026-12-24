// 实测性能：真实显卡、有窗口、1920×1080。用法：node tools/measure.mjs [档位=auto] [机位…]
// 统计每帧间隔（requestAnimationFrame）：平均帧率、最慢的 1/4 秒、单帧最长间隔，以及显卡计时器给出的耗时
import { open } from './browser.mjs';
const [quality = 'auto', ...ids] = process.argv.slice(2);
const b = await open({ width: 1920, height: 1080 });
console.log('显卡：', b.gpu, '\n档位：', quality);
const all = await b.page.evaluate(() => window.__g.PRESETS.map((p) => p.id));
const run = (label, ms) => b.page.evaluate(async ([label, ms]) => {
  const d = [];
  let last = performance.now();
  const end = last + ms, g = [];
  await new Promise((res) => { const f = (t) => { const n = performance.now(); d.push(n - last); last = n; g.push(window.__g.stats().gpu); n < end ? requestAnimationFrame(f) : res(); }; requestAnimationFrame(f); });
  d.shift();
  let low = 1e9;                                   // 最慢的 1/4 秒窗口
  for (let i = 0; i < d.length; i++) { let t = 0, n = 0; for (let j = i; j < d.length && t < 250; j++) { t += d[j]; n++; } if (t >= 250) low = Math.min(low, (n * 1000) / t); }
  d.sort((x, y) => x - y); g.sort((x, y) => x - y);
  const avg = d.reduce((x, y) => x + y, 0) / d.length;
  const c = document.getElementById('view'), s = window.__g.R.live.inScale[1];
  return `${label.padEnd(10)} 平均 ${(1000 / avg).toFixed(0)} 帧/秒　最慢的 1/4 秒 ${low.toFixed(0)} 帧/秒　单帧最长 ${d[d.length - 1].toFixed(0)} ms　显卡中位 ${g[g.length >> 1].toFixed(1)} ms　输出 ${c.width}×${c.height}　内部 ${(s * 100).toFixed(0)}%`;
}, [label, ms]);
await b.page.evaluate((q) => { window.__g.P.quality = q; }, quality);
for (const id of ids.length ? ids : all) {
  await b.page.evaluate((id) => window.__g.app.preset(id, 300), id);
  await b.page.waitForTimeout(2200);
  console.log(await run(id, 4000));
}
if (!ids.length) {
  await b.page.evaluate(() => { const g = window.__g; g.app.preset('default', 300); });
  await b.page.waitForTimeout(1500);
  const drag = (async () => { const m = b.page.mouse; await m.move(960, 500); await m.down(); for (let i = 0; i < 200; i++) { await m.move(960 + 300 * Math.sin(i / 20), 500 + 60 * Math.sin(i / 13)); await b.page.waitForTimeout(14); } await m.up(); })();
  console.log(await run('拖动中', 3000));
  await drag;
}
await b.close();
