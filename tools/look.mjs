// 看图用：node tools/look.mjs 输出目录 [机位,机位…] [JSON 覆盖参数]
import fs from 'node:fs';
import { open } from './browser.mjs';
const [out = 'shots', which = '', extra = '{}'] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const b = await open({ width: 640, height: 360 });
console.log('显卡：', b.gpu);
const presets = await b.page.evaluate(() => window.__g.PRESETS.map((p) => ({ id: p.id, cam: p.cam })));
const o = JSON.parse(extra);
for (const p of presets) {
  if (which && !which.split(',').includes(p.id)) continue;
  const small = p.id !== 'default' && p.id !== 'close' ? { w: 960, h: 540 } : {};
  const r = await b.page.evaluate((o) => window.__g.still(o), { samples: 10, ...small, ...o, cam: { ...p.cam, ...(o.cam || {}) } });
  fs.writeFileSync(`${out}/${o.tag || ''}${p.id}.png`, Buffer.from(r.png, 'base64'));
  console.log(p.id, r.ms.toFixed(0) + ' ms');
}
await b.close();
