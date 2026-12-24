import './style.css';
import { Renderer, pixelsToPNG } from './renderer.js';
import { DEFAULTS, PRESETS, orbitScene, compareScene, fallScene } from './scene.js';
import { Fall } from './fall.js';

const TIME_SCALE = 5;
const canvas = document.getElementById('view');
const R = new Renderer(canvas);
const P = { ...DEFAULTS };
const S = { time: 400 };
const STILL_Q = { h: 0.16, maxSteps: 700, sub: 8, ringSS: 8 };

window.__g = {
  P, S, R, PRESETS,
  async still({ cam = {}, w = 1920, h = 1080, samples = 16, time = S.time, flags = {}, compare = false, q = {}, fall = null } = {}) {
    const p = { ...P, ...cam };
    const t0 = performance.now();
    const F = fall && new Fall(p.a, (p.azim * Math.PI) / 180);
    const fs = F && (fall.r ? F.at(null, fall.r).s : fall.s);
    const scene = F ? fallScene(p, F, fs, fall.look || {}, time, fall.fov || 72, w / h, flags).scene
      : (compare ? compareScene : orbitScene)(p, time, w / h, flags);
    const px = await R.still(scene, { w, h, samples, q: { ...STILL_Q, ...q } });
    const ms = performance.now() - t0;
    const b = await pixelsToPNG(px, w, h);
    const u = new Uint8Array(await b.arrayBuffer());
    let s = ''; for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768));
    return { png: btoa(s), ms };
  },
  // 逐帧录制：画到画布上，返回 JPEG
  async film({ cam = {}, w = 1920, h = 1080, samples = 8, time = S.time, fall = null } = {}) {
    const p = { ...P, ...cam };
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; R.freeSet(this.set); this.set = R.makeSet(w, h); }
    const F = fall && (this.fall ??= new Fall(p.a, (p.azim * Math.PI) / 180));
    const scene = F ? fallScene(p, F, fall.s, fall.look || {}, time, 72, w / h).scene : orbitScene(p, time, w / h);
    await R.still(scene, { w, h, samples, q: STILL_Q, set: this.set, toCanvas: true });
    const b = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.96));
    const u = new Uint8Array(await b.arrayBuffer());
    let s = ''; for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768));
    return btoa(s);
  },
  ready: true,
};
