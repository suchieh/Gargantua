import './style.css';
import { Renderer, pixelsToPNG } from './renderer.js';
import { DEFAULTS, PRESETS, orbitScene, compareScene, fallScene } from './scene.js';
import { Fall } from './fall.js';
import { buildUI } from './ui.js';

const TIME_SCALE = 5;             // 放映 1 秒 = 5 M（对 1000 万倍太阳质量的黑洞约为 4 分钟）
const FALL_FOV = 72;
const CONVERGED = 96;             // 静止画面累积到这么多子帧就停止渲染，省电
// scale 上限；h 步长；sub 盘内采样；ringSS 临界曲线加密；px 输出像素数上限；ms 目标显卡耗时
const TIERS = {
  fast: { max: 0.75, min: 0.35, h: 0.26, maxSteps: 260, sub: 4, ringSS: 10, px: 2.1e6, ms: 9 },
  auto: { max: 1, min: 0.4, h: 0.22, maxSteps: 320, sub: 5, ringSS: 12, px: 3.8e6, ms: 13 },
  high: { max: 1, min: 1, h: 0.18, maxSteps: 500, sub: 7, ringSS: 12, px: 8.4e6, ms: Infinity },
};
const STILL_Q = { h: 0.16, maxSteps: 700, sub: 8, ringSS: 8 };

const $ = (id) => document.getElementById(id);
const canvas = $('view'), veil = $('veil');
const clamp = (x, a, b) => Math.min(Math.max(x, a), b);
const ease = (x) => { x = clamp(x, 0, 1); return x * x * x * (x * (6 * x - 15) + 10); };
const qs = new URLSearchParams(location.search);

function fail(msg) { $('error').hidden = false; $('error').textContent = msg; veil.style.opacity = 0; }

let R;
try { R = new Renderer(canvas); } catch (e) { fail(e.message); throw e; }

const P = { ...DEFAULTS };                         // 当前参数（镜头参数会平滑追上 goal）
if (qs.get('quality') in TIERS) P.quality = qs.get('quality');
const CAM = ['incl', 'azim', 'dist', 'fov', 'roll', 'panX', 'panY'];
const goal = Object.fromEntries(CAM.map((k) => [k, P[k]]));
const S = { time: 330, paused: false, showDisk: true, showSky: true, mode: 'orbit', compare: false, preset: 'default', busy: true, lost: false };
let tween = null, dirty = true, coarseUntil = 0, movingUntil = 0;
let scale = 0.7, veilA = 1, veilTo = 0, veilRate = 0.8;

// ---------------------------------------------------------------------
//  动作
// ---------------------------------------------------------------------
const app = {
  P, S,
  set(k, v, live) {
    if (CAM.includes(k)) { tween = null; S.preset = null; goal[k] = v; if (k !== 'dist') P[k] = v; } else P[k] = v;
    if (live && (k === 'a' || k === 'rout')) coarseUntil = performance.now() + 250;     // 拖自旋时盘面用低分辨率切片
    dirty = true;
  },
  show(k, v) { S[k] = v; dirty = true; },
  pause(v = !S.paused) { S.paused = v; dirty = true; },
  preset(id, ms = 2600) {
    const p = PRESETS.find((q) => q.id === id);
    if (!p) return;
    if (S.mode === 'fall') app.fallExit();
    S.compare = false;
    S.preset = id;
    const from = Object.fromEntries(CAM.map((k) => [k, P[k]])), to = { ...p.cam };
    to.azim = from.azim + ((((to.azim - from.azim) % 360) + 540) % 360) - 180;          // 走近的那一边
    tween = { from, to, t: 0, ms };
    dirty = true;
  },
  compare() { if (S.mode === 'fall') app.fallExit(); S.compare = !S.compare; dirty = true; },
  panel(v) { ui.panel(v); },
  reset() { Object.assign(P, { ...DEFAULTS, ...Object.fromEntries(CAM.map((k) => [k, P[k]])), quality: P.quality }); S.showDisk = S.showSky = true; S.paused = false; app.preset('default', 1200); },

  // ---- 坠入 ----
  fall() {
    if (S.mode === 'fall' || S.busy) return;
    tween = null;
    ui.panel(false);
    fadeTo(0, 0.6, () => {
      S.mode = 'fall'; S.compare = false;
      F = { path: new Fall(P.a, (P.azim * Math.PI) / 180), s: 0, play: true, t0: S.time, yaw: 0, pitch: 0, turn: null };
      dirty = true;
      fadeTo(1, 1.2);
      ui.hint('拖动转头　空格暂停　B 回头　Esc 退出', 5000);
    });
  },
  fallExit(fadeIn = 0.8) {
    if (S.mode !== 'fall') return;
    const back = () => { S.mode = 'orbit'; F = null; ui.endFall(); dirty = true; fadeTo(1, fadeIn); };
    if (F.s >= F.path.duration) { veilA = 1; back(); } else fadeTo(0, 0.4, back);
  },
  fallToggle() { if (F) { if (F.s >= F.path.fallTime) F.s = 0; F.play = !F.play; dirty = true; } },
  fallScrub(x, live) { if (F) { F.s = x * F.path.fallTime; F.hold = live; dirty = true; movingUntil = performance.now() + 150; } },
  lookBack() {
    if (!F) return;
    const back = Math.abs(Math.cos(F.yaw / 2)) < 0.7;            // 现在正看着后方吗？
    const base = Math.round(F.yaw / (2 * Math.PI)) * 2 * Math.PI;
    F.turn = { y0: F.yaw, p0: F.pitch, y1: back ? (F.yaw > base ? base : base) : base + Math.PI, t: 0 };
    if (back) F.turn.y1 = Math.round(F.yaw / (2 * Math.PI)) * 2 * Math.PI;
  },

  async exportPNG(w, h) {
    if (S.busy) return;
    S.busy = true;
    ui.exporting(0);
    try {
      const px = await R.still(buildScene(w / h), { w, h, samples: 24, q: STILL_Q, onProgress: (p) => ui.exporting(p) });
      const blob = await pixelsToPNG(px, w, h), a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `Gargantua_a${P.a.toFixed(2)}_${w}x${h}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 20000);
      ui.hint('已导出 ' + a.download);
    } catch (e) { ui.hint('导出失败：' + e.message, 8000); }
    ui.exporting(null);
    S.busy = false; dirty = true;
  },
};
let F = null;
const ui = buildUI($('ui'), app);
if (qs.get('ui') === '0') ui.hidden(true);

let veilDone = null;
function fadeTo(bright, sec, done) { veilTo = 1 - bright; veilRate = 1 / sec; veilDone = done || null; }

// ---------------------------------------------------------------------
//  场景
// ---------------------------------------------------------------------
function buildScene(aspect) {
  const flags = { showDisk: S.showDisk, showSky: S.showSky };
  if (S.mode === 'fall') return fallScene(P, F.path, F.s, { yaw: F.yaw, pitch: F.pitch }, F.t0, FALL_FOV, aspect, flags).scene;
  // 在盘的半径以内时，镜头不停在盘里面，而是从盘的上方滑到下方
  const near = 4.5 * clamp((P.rout + 2 - P.dist) / 3, 0, 1), d = P.incl - 90;
  const Q = near > 0 && Math.abs(d) < near && !tween ? { ...P, incl: 90 + (d < 0 ? -near : near) } : P;
  return (S.compare ? compareScene : orbitScene)(Q, S.time, aspect, flags);
}

// ---------------------------------------------------------------------
//  输入
// ---------------------------------------------------------------------
{
  const pts = new Map();
  let pinch = 0, lastTap = 0;
  const span = () => { const [a, b] = [...pts.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 2) pinch = span();
    canvas.classList.add('drag');
  });
  canvas.addEventListener('pointermove', (e) => {
    const p = pts.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    p.x = e.clientX; p.y = e.clientY;
    if (pts.size === 2) { const s = span(); zoom(pinch / s); pinch = s; return; }
    if (S.mode === 'fall') {
      F.turn = null;
      const k = (FALL_FOV * Math.PI) / 180 / innerHeight;
      F.yaw -= dx * k; F.pitch = clamp(F.pitch + dy * k, -1.5, 1.5);
      dirty = true; movingUntil = performance.now() + 150;
      return;
    }
    if (tween) { tween = null; for (const k of CAM) goal[k] = P[k]; }
    S.preset = null;
    // 镜头有倾斜，把拖动方向转回水平/竖直再换算
    const r = S.compare ? 0 : (P.roll * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
    goal.azim -= (c * dx - s * dy) * 0.22;
    goal.incl = clamp(goal.incl - (s * dx + c * dy) * 0.18, 0, 180);
  });
  const up = (e) => { pts.delete(e.pointerId); if (!pts.size) canvas.classList.remove('drag'); };
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);
  const zoom = (k) => { if (S.mode === 'fall') return; if (tween) { tween = null; for (const q of CAM) goal[q] = P[q]; } S.preset = null; goal.dist = clamp(goal.dist * k, 6, 80); };
  canvas.addEventListener('wheel', (e) => { e.preventDefault(); zoom(Math.exp(clamp(e.deltaY, -240, 240) * 0.0011)); }, { passive: false });

  let idleT = 0;
  const wake = () => { ui.idle(false); clearTimeout(idleT); idleT = setTimeout(() => ui.idle(true), 3500); };
  addEventListener('pointermove', wake);
  wake();

  addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.target.tagName === 'SELECT') return;
    const k = e.key.toLowerCase();
    wake();
    if (k === 'h') { if (ui.hidden() === false) ui.hint('按 H 再次隐藏界面', 2000); } else if (k === ' ') {
      if (e.target.tagName === 'BUTTON') return;
      e.preventDefault();
      if (S.mode === 'fall') app.fallToggle(); else app.pause();
    } else if (k === 'f') app.fall();
    else if (k === 'c') app.compare();
    else if (k === 'p' && S.mode !== 'fall') app.panel();
    else if (k === 'b') app.lookBack();
    else if (k === 'escape') { if (S.mode === 'fall') app.fallExit(); else ui.panel(false); } else if (k >= '1' && k <= String(PRESETS.length)) app.preset(PRESETS[k - 1].id);
  });
}

// ---------------------------------------------------------------------
//  主循环
// ---------------------------------------------------------------------
let last = 0, fps = 60, ema = 0, sinceTune = 0, tier = null, prevCam = '';
const lerpLog = (a, b, t) => a * (b / a) ** t;

function stepCamera(dt) {
  if (tween) {
    tween.t += (dt * 1000) / tween.ms;
    const e = ease(tween.t);
    for (const k of CAM) P[k] = k === 'dist' ? lerpLog(tween.from[k], tween.to[k], e) : tween.from[k] + (tween.to[k] - tween.from[k]) * e;
    if (tween.t >= 1) tween = null;
    for (const k of CAM) goal[k] = P[k];
  } else {
    const f = 1 - Math.exp(-dt * 11);                            // 追赶目标：既是平滑也是惯性
    for (const k of CAM) { const d = goal[k] - P[k]; P[k] = Math.abs(d) < 1e-4 ? goal[k] : P[k] + d * f; }
  }
  if (!tween && (P.azim < 0 || P.azim >= 360)) { const n = -360 * Math.floor(P.azim / 360); P.azim += n; goal.azim += n; }
}

function stepFall(dt) {
  if (F.turn) {
    F.turn.t += dt / 1.6;
    const e = ease(F.turn.t);
    F.yaw = F.turn.y0 + (F.turn.y1 - F.turn.y0) * e; F.pitch = F.turn.p0 * (1 - e);
    if (F.turn.t >= 1) F.turn = null;
    dirty = true;
  }
  if (F.play && !F.hold) {
    F.s += dt;
    if (F.s >= F.path.duration) { app.fallExit(2.2); return false; }
  }
  return true;
}

function loop(now) {
  requestAnimationFrame(loop);
  const raw = (now - last) / 1000;
  last = now;
  if (S.busy || S.lost || document.hidden) return;
  const dt = clamp(raw, 0, 0.1);
  if (raw > 0 && raw < 0.25) fps += (1 / raw - fps) * 0.05;

  // 黑幕（开场、进出坠入）
  if (veilA !== veilTo) {
    veilA = veilTo > veilA ? Math.min(veilA + dt * veilRate, veilTo) : Math.max(veilA - dt * veilRate, veilTo);
    veil.style.opacity = ease(veilA);
    if (veilA === veilTo && veilDone) { const f = veilDone; veilDone = null; f(); }
  }

  stepCamera(dt);
  if (S.mode === 'fall' && !stepFall(dt)) return;
  const running = !S.paused && P.speed > 0;
  if (S.mode === 'orbit' && running) S.time += dt * TIME_SCALE * P.speed;

  // ---- 输出尺寸 ----
  const T = TIERS[P.quality], dpr = Math.min(devicePixelRatio || 1, 2);
  let w = Math.max(16, Math.round(innerWidth * dpr)), h = Math.max(16, Math.round(innerHeight * dpr));
  const k = Math.min(1, Math.sqrt(T.px / (w * h)));
  w = Math.round(w * k); h = Math.round(h * k);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; dirty = true; }

  // ---- 镜头是否在动 ----
  const cam = S.mode === 'fall' ? '' : CAM.map((q) => P[q].toFixed(4)).join() + S.compare;
  if (cam !== prevCam) { prevCam = cam; movingUntil = now + 120; dirty = true; }
  const moving = now < movingUntil || (S.mode === 'fall' && (F.play || F.turn));
  const alive = S.mode === 'fall' ? F.play : running;
  if (tier !== P.quality) { tier = P.quality; scale = clamp(scale, T.min, T.max); sinceTune = -20; dirty = true; }

  if (!dirty && !alive && !moving && R.live && R.live.count >= CONVERGED) { report(); return; }

  // ---- 自动内部分辨率：让显卡耗时贴近目标 ----
  if (R.gpuMs > 0) ema += (R.gpuMs - ema) * 0.18;
  if (T.ms < 1e6 && ++sinceTune > (ema > T.ms * 1.6 ? 7 : 20) && ema > 0) {
    const ratio = T.ms / ema;
    if (ratio < 0.92 || (ratio > 1.18 && scale < T.max)) { scale = clamp(scale * clamp(Math.sqrt(ratio), 0.7, 1.08), T.min, T.max); sinceTune = 0; }
  } else if (T.ms >= 1e6) scale = T.max;
  const coarse = now < coarseUntil;
  let s = scale;
  if (moving && P.quality !== 'high') s *= 0.86;                 // 拖动时临时降级
  if (moving && P.quality === 'high') s = 0.8;
  s = Math.round(s * 40) / 40;

  // 静止时：盘在转就只混合最近几帧；暂停时一直累积到收敛
  const still = !alive && !moving;
  // 贴近黑洞时临界曲线张得很大，不再是细线，不需要那么密的加密采样
  const near = S.mode === 'fall' && F.path.at(F.s).r < 5;
  try {
    R.frame(buildScene(w / h), { scale: still ? Math.max(s, 0.75) : s, h: T.h, maxSteps: T.maxSteps, sub: T.sub, ringSS: near ? 3 : T.ringSS }, w, h, {
      reset: dirty && still, maxW: still ? 400 : moving ? 2.2 : 6, clip: !still, coarse,
    });
  } catch (e) { if (!R.gl.isContextLost()) { fail(e.message); S.busy = true; throw e; } }
  dirty = coarse;
  report();

  function report() {
    const info = `${Math.round(fps)} 帧/秒　显卡 ${R.gpuMs ? R.gpuMs.toFixed(1) + ' 毫秒' : '—'}<br>输出 ${canvas.width} × ${canvas.height}　内部 ${Math.round(s0() * 100)}%`;
    if (now - (report.t || 0) > 200 || dirty) { loop.info = info; report.t = now; }
    ui.sync(P, S, loop.info);
    if (S.mode === 'fall') { const q = F.path.state(F.s, F); ui.syncFall({ ...q, s: F.s }, F.path, F.play); }
  }
  function s0() { return R.live && R.live.inScale ? R.live.inScale[1] : scale; }
}

// ---- 上下文丢失与恢复、标签页切换 ----
canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); S.lost = true; });
canvas.addEventListener('webglcontextrestored', () => {
  try { R.init(); S.lost = false; dirty = true; } catch (e) { fail(e.message); }
});
document.addEventListener('visibilitychange', () => { last = performance.now(); dirty = true; });

// 着色器在后台编译；这段时间黑幕上写着“正在准备”
R.ready().then(() => {
  S.busy = false;
  requestAnimationFrame((t) => {
    last = t; loop(t);
    veil.textContent = '';
    veilTo = 0;
    ui.hint('拖动旋转　滚轮缩放　H 隐藏界面', 6500);
  });

  // 开发模式下给截图、录制与测量脚本用的入口；构建产物里没有
  if (import.meta.env.DEV) {
    import('./devtools.js').then((m) => m.install({ R, S, P, app, canvas, STILL_Q, getF: () => F, stats: () => ({ fps, ema, scale, gpu: R.gpuMs }) }));
  }
}).catch((e) => { fail(e.message); throw e; });
