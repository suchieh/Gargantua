// 生成 screenshots/ 里的成品图（1920×1080，无界面）：node tools/shots.mjs
import fs from 'node:fs';
import { open } from './browser.mjs';
const b = await open({ width: 640, height: 360 });
console.log('显卡：', b.gpu);
const presets = await b.page.evaluate(() => window.__g.PRESETS.map((p) => ({ name: p.name, cam: p.cam })));
const jobs = presets.map((p, i) => [`${i + 1}-${p.name}`, { cam: p.cam }]);
jobs.push(['6-自旋对照-左0-右0.9', { compare: true }]);
jobs.push(['7-坠入-1-启程', { fall: { r: 24 } }], ['7-坠入-2-掠过盘面', { fall: { r: 6 } }],
  ['7-坠入-3-越过视界', { fall: { r: 1.42 } }], ['7-坠入-4-视界内回头', { fall: { r: 1.2, look: { yaw: Math.PI } } }]);
for (const [name, o] of jobs) {
  const r = await b.page.evaluate((o) => window.__g.still(o), { w: 1920, h: 1080, samples: 40, ...o });
  fs.writeFileSync(`screenshots/${name}.png`, Buffer.from(r.png, 'base64'));
  console.log(name, r.ms.toFixed(0) + ' ms');
}
await b.close();
