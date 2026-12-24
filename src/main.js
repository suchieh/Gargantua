import './style.css';
import { Renderer, pixelsToPNG } from './renderer.js';
import { DEFAULTS, PRESETS, orbitScene, compareScene } from './scene.js';

const TIME_SCALE = 5;
const canvas = document.getElementById('view');
const R = new Renderer(canvas);
const P = { ...DEFAULTS };
const S = { time: 400 };
const STILL_Q = { h: 0.16, maxSteps: 700, sub: 8, ringSS: 8 };

window.__g = {
  P, S, R, PRESETS,
  async still({ cam = {}, w = 1920, h = 1080, samples = 16, time = S.time, flags = {}, compare = false, q = {} } = {}) {
    const p = { ...P, ...cam };
    const t0 = performance.now();
    const scene = (compare ? compareScene : orbitScene)(p, time, w / h, flags);
    const px = await R.still(scene, { w, h, samples, q: { ...STILL_Q, ...q } });
    const ms = performance.now() - t0;
    const b = await pixelsToPNG(px, w, h);
    const u = new Uint8Array(await b.arrayBuffer());
    let s = ''; for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768));
    return { png: btoa(s), ms };
  },
  ready: true,
};
