// 只在开发服务器里加载：tools/ 下的截图、录制、测量脚本通过 window.__g 调用
import { pixelsToPNG } from './renderer.js';
import { PRESETS, orbitScene, compareScene, fallScene } from './scene.js';
import { Fall } from './fall.js';

const base64 = async (blob) => {
  const u = new Uint8Array(await blob.arrayBuffer());
  let s = '';
  for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768));
  return btoa(s);
};

export function install({ R, S, P, app, canvas, STILL_Q, getF, stats }) {
  let set = null, path = null;
  const build = (p, { compare, fall, flags, time }, aspect) => {
    if (!fall) return (compare ? compareScene : orbitScene)(p, time, aspect, flags);
    if (!path || path.a !== p.a) path = new Fall(p.a, (p.azim * Math.PI) / 180);
    const s = fall.r ? path.at(null, fall.r).s : fall.s;
    return fallScene(p, path, s, fall.look || {}, time, fall.fov || 72, aspect, flags).scene;
  };
  window.__g = {
    P, S, R, PRESETS, app, getF, stats, path: () => path,
    // 一张静帧 → PNG
    async still({ cam = {}, w = 1920, h = 1080, samples = 16, q = {}, ...o } = {}) {
      S.busy = true;
      const t0 = performance.now();
      const px = await R.still(build({ ...P, ...cam }, { time: 330, ...o }, w / h), { w, h, samples, q: { ...STILL_Q, ...q } });
      const ms = performance.now() - t0;
      return { png: await base64(await pixelsToPNG(px, w, h)), ms };
    },
    // 逐帧录制 → JPEG
    async film({ cam = {}, w = 1920, h = 1080, samples = 8, ...o } = {}) {
      S.busy = true;
      if (!set) { canvas.width = w; canvas.height = h; set = R.makeSet(w, h); }
      await R.still(build({ ...P, ...cam }, { time: 330, ...o }, w / h), { w, h, samples, q: STILL_Q, set, toCanvas: true });
      return base64(await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.96)));
    },
    // 中间一行里阴影的左右边界（0–1），供 tools/gpu-check.mjs 用
    async edges({ cam, w, h, q }) {
      S.busy = true;
      const p = { ...P, ...cam }, gl = R.gl, T = Math.tan((p.fov * Math.PI) / 360);
      const s = orbitScene(p, 330, 1, { showDisk: false });
      s.views[0].proj = [T, T * (h / w), 0, 0];
      const g = R.makeSet(w, h);
      await R.still(s, { w, h, samples: 1, q: { ...STILL_Q, ringSS: 1, ...q }, set: g, toCanvas: true });
      gl.bindFramebuffer(gl.FRAMEBUFFER, g.g.fb);
      gl.readBuffer(gl.COLOR_ATTACHMENT1);
      const px = new Float32Array(w * 4);
      gl.readPixels(0, h >> 1, w, 1, gl.RGBA, gl.FLOAT, px);
      gl.readBuffer(gl.COLOR_ATTACHMENT0);
      R.freeSet(g);
      let a = -1, b = -1;
      for (let i = 0; i < w; i++) if (px[i * 4 + 3] > 0.5) { if (a < 0) a = i; b = i + 1; }
      return [a / w, b / w];
    },
    ready: true,
  };
}
