// 在真实显卡上核对着色器：关掉盘，放大赤道方向的阴影左右边界，与解析临界冲击参数比较。
// 用法：node tools/gpu-check.mjs
import { open } from './browser.mjs';
import { criticalB, angularMomentum } from '../src/kerr.js';
import { orbitCamera } from '../src/camera.js';

const b = await open({ width: 640, height: 360 });
console.log('显卡：', b.gpu);
let worst = 0;
for (const a of [0, 0.6, 0.9, 0.99]) {
  const cam = { a, incl: 90, azim: 0, dist: 40, fov: 22, roll: 0, panX: 0, panY: 0, bloom: 0 };
  for (const [q, name] of [[{ h: 0.26, maxSteps: 260 }, '流畅'], [{ h: 0.16, maxSteps: 700 }, '高画质']]) {
    const e = await b.page.evaluate((o) => window.__g.edges(o), { cam, q, w: 2048, h: 16 });
    const c = orbitCamera(a, cam);
    const T = Math.tan((cam.fov * Math.PI) / 360);
    const out = e.map((x) => {
      const v = [(x * 2 - 1) * T, 0, 1], l = Math.hypot(...v);
      const p = c.pU.map((q0, k) => q0 - (v[0] * c.pR[k] + v[2] * c.pF[k]) / l);
      return angularMomentum(c.x, p.slice(1)) / -p[0];
    }).sort((x, y) => y - x);
    const ref = [criticalB(a), criticalB(a, false)];
    const err = out.map((v, i) => Math.abs(v / ref[i] - 1));
    worst = Math.max(worst, ...err);
    console.log(`a=${a} ${name}  b = ${out.map((v) => v.toFixed(4)).join(' / ')}  参考 ${ref.map((v) => v.toFixed(4)).join(' / ')}  误差 ${err.map((v) => (v * 100).toFixed(3) + '%').join(' / ')}`);
  }
}
await b.close();
console.log(worst < 0.005 ? '通过' : '未通过', '最大误差', (worst * 100).toFixed(3) + '%');
process.exit(worst < 0.005 ? 0 : 1);
