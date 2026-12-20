import './style.css';
import { Renderer, pixelsToPNG } from './renderer.js';
import { orbitCamera } from './camera.js';

// ---------------------------------------------------------------------
//  画质档位
// ---------------------------------------------------------------------
// scale：内部渲染分辨率相对画布的比例；stepScale：积分步长 = stepScale × r；spp：每像素采样数
const QUALITY = {
  preview:  { label: '预览（流畅）', scale: 0.5,  dprMax: 1,   maxSteps: 240, stepScale: 0.09,  spp: 1 },
  balanced: { label: '均衡',         scale: 0.75, dprMax: 1.5, maxSteps: 380, stepScale: 0.06,  spp: 1 },
  high:     { label: '高画质（较慢）', scale: 1.0, dprMax: 2,   maxSteps: 720, stepScale: 0.035, spp: 2 },
};
const EXPORT_OPTS = { maxSteps: 1000, stepScale: 0.028, spp: 12, bandHeight: 48 };

// ---------------------------------------------------------------------
//  参数（含默认值）
// ---------------------------------------------------------------------
const DEFAULTS = {
  incl: 82,        // 观察倾角（度）
  azim: 90,        // 方位角（度）
  dist: 30,        // 观察距离（M）
  fov: 52,         // 竖直视场角（度）
  diskBright: 1.0,
  diskIn: 6,
  diskOut: 14,
  diskTemp: 4500,
  speed: 1.0,
  doppler: 1.0,
  bloom: 1.0,
  starBright: 1.0,
  exposure: 1.0,
  quality: 'preview',
};

const SLIDERS = [
  { group: '视角' },
  { key: 'incl', label: '观察倾角', min: 0, max: 180, step: 0.5, unit: '°', hint: '视线与盘法线的夹角：0° 正上方俯视，90° 侧视（盘面边缘），180° 从下方仰视' },
  { key: 'azim', label: '方位角', min: 0, max: 360, step: 0.5, unit: '°', hint: '绕黑洞自转轴水平环绕的角度' },
  { key: 'dist', label: '观察距离', min: 5, max: 120, step: 0.1, unit: 'M', log: true, hint: '相机到黑洞中心的距离，单位为黑洞质量 M（事件视界半径 = 2M）' },
  { key: 'fov', label: '视场角', min: 15, max: 110, step: 1, unit: '°', hint: '画面竖直方向的张角，越小越像长焦镜头' },
  { group: '吸积盘' },
  { key: 'diskBright', label: '盘亮度', min: 0, max: 4, step: 0.01, hint: '吸积盘辐射强度的整体倍率' },
  { key: 'diskIn', label: '盘内半径', min: 3, max: 16, step: 0.1, unit: 'M', hint: '史瓦西黑洞的最内稳定圆轨道（ISCO）在 6M，物理上薄盘内缘就在这里' },
  { key: 'diskOut', label: '盘外半径', min: 8, max: 60, step: 0.5, unit: 'M', hint: '吸积盘外缘半径' },
  { key: 'diskTemp', label: '盘温度', min: 2000, max: 12000, step: 50, unit: 'K', hint: '盘最热处（静止系）的颜色温度；观测颜色还会被红移改变' },
  { key: 'speed', label: '自转速度', min: 0, max: 4, step: 0.01, unit: '×', hint: '动画时间流速；各半径按开普勒角速度 Ω = r^-3/2 转动（内快外慢）。0 = 暂停' },
  { group: '相对论与成像' },
  { key: 'doppler', label: '多普勒强度', min: 0, max: 1.5, step: 0.01, hint: '红移因子 g 的指数：1 = 物理真实（多普勒 + 引力红移），0 = 关闭，>1 夸张' },
  { key: 'bloom', label: '泛光强度', min: 0, max: 3, step: 0.01, hint: '高亮区域向周围扩散的辉光（模拟镜头散射）' },
  { key: 'exposure', label: '曝光', min: 0.1, max: 4, step: 0.01, log: true, hint: '色调映射前的整体曝光' },
  { key: 'starBright', label: '星空亮度', min: 0, max: 4, step: 0.01, hint: '背景星空与星系的亮度' },
];

// ---------------------------------------------------------------------
//  状态与 URL 参数（截图脚本也用 URL 参数控制视角）
// ---------------------------------------------------------------------
const qs = new URLSearchParams(location.search);
const P = { ...DEFAULTS };
for (const k of Object.keys(DEFAULTS)) {
  if (qs.has(k)) P[k] = k === 'quality' ? qs.get(k) : parseFloat(qs.get(k));
}
if (!QUALITY[P.quality]) P.quality = 'preview';
const state = {
  time: qs.has('t') ? parseFloat(qs.get('t')) : 0,
  paused: qs.get('pause') === '1',
  showDisk: qs.get('disk') !== '0',
  showSky: qs.get('sky') !== '0',
  exporting: false,
  interactingUntil: 0,
};
const hideUI = qs.get('ui') === '0';

// 背景星系放在默认视角下黑洞的正后方（略偏一点），这样默认画面能看到爱因斯坦环
const galCam = orbitCamera(DEFAULTS.incl - 2.5, DEFAULTS.azim + 3, 1);
const GAL_DIR = galCam.fwd;

// ---------------------------------------------------------------------
//  初始化
// ---------------------------------------------------------------------
const canvas = document.getElementById('view');
const errBox = document.getElementById('error');
let renderer;
try {
  renderer = new Renderer(canvas);
} catch (e) {
  showError(e.message);
  throw e;
}

function showError(msg) {
  errBox.textContent = msg;
  errBox.hidden = false;
}

function sceneState() {
  P.diskOut = Math.max(P.diskOut, P.diskIn + 1);
  return {
    cam: orbitCamera(P.incl, P.azim, P.dist),
    dist: P.dist,
    fov: P.fov,
    time: state.time,
    diskIn: P.diskIn,
    diskOut: P.diskOut,
    diskBright: P.diskBright,
    diskTemp: P.diskTemp,
    doppler: P.doppler,
    starBright: P.starBright,
    bloom: P.bloom,
    exposure: P.exposure,
    showDisk: state.showDisk,
    showSky: state.showSky,
    galDir: GAL_DIR,
    debug: qs.get('debug') === '1',
  };
}

// ---------------------------------------------------------------------
//  控制面板
// ---------------------------------------------------------------------
const panel = document.getElementById('panel');
const controlsBox = document.getElementById('controls');
const inputs = {};

function sliderToValue(def, t) {
  if (!def.log) return t;
  return def.min * Math.pow(def.max / def.min, t);
}
function valueToSlider(def, v) {
  if (!def.log) return v;
  return Math.log(v / def.min) / Math.log(def.max / def.min);
}
function fmt(def, v) {
  const digits = def.step >= 1 ? 0 : def.step >= 0.1 ? 1 : 2;
  return v.toFixed(digits) + (def.unit ? ' ' + def.unit : '');
}

for (const def of SLIDERS) {
  if (def.group) {
    const h = document.createElement('h3');
    h.textContent = def.group;
    controlsBox.appendChild(h);
    continue;
  }
  const row = document.createElement('label');
  row.className = 'row';
  row.title = def.hint || '';
  const name = document.createElement('span');
  name.className = 'name';
  name.textContent = def.label;
  const val = document.createElement('span');
  val.className = 'val';
  const input = document.createElement('input');
  input.type = 'range';
  if (def.log) {
    input.min = 0; input.max = 1; input.step = 0.001;
  } else {
    input.min = def.min; input.max = def.max; input.step = def.step;
  }
  input.addEventListener('input', () => {
    let v = sliderToValue(def, parseFloat(input.value));
    P[def.key] = v;
    if (def.key === 'diskIn' && P.diskOut < v + 1) { P.diskOut = v + 1; syncUI('diskOut'); }
    if (def.key === 'diskOut' && v < P.diskIn + 1) { P.diskOut = P.diskIn + 1; syncUI('diskOut'); }
    val.textContent = fmt(def, P[def.key]);
  });
  const hint = document.createElement('small');
  hint.textContent = def.hint || '';
  row.append(name, val, input, hint);
  controlsBox.appendChild(row);
  inputs[def.key] = { def, input, val };
}

function syncUI(key) {
  const keys = key ? [key] : Object.keys(inputs);
  for (const k of keys) {
    const { def, input, val } = inputs[k];
    input.value = valueToSlider(def, P[k]);
    val.textContent = fmt(def, P[k]);
  }
}
syncUI();

// 画质档位
const qualitySel = document.getElementById('quality');
for (const [k, q] of Object.entries(QUALITY)) {
  const o = document.createElement('option');
  o.value = k; o.textContent = q.label;
  qualitySel.appendChild(o);
}
qualitySel.value = P.quality;
qualitySel.addEventListener('change', () => { P.quality = qualitySel.value; resize(); });

// 开关
const chkDisk = document.getElementById('chk-disk');
const chkSky = document.getElementById('chk-sky');
const chkPause = document.getElementById('chk-pause');
chkDisk.checked = state.showDisk;
chkSky.checked = state.showSky;
chkPause.checked = state.paused;
chkDisk.addEventListener('change', () => (state.showDisk = chkDisk.checked));
chkSky.addEventListener('change', () => (state.showSky = chkSky.checked));
chkPause.addEventListener('change', () => (state.paused = chkPause.checked));

document.getElementById('btn-reset').addEventListener('click', () => {
  const q = P.quality;
  Object.assign(P, DEFAULTS, { quality: q });
  syncUI();
});
document.getElementById('btn-toggle').addEventListener('click', () => panel.classList.toggle('collapsed'));
if (hideUI) {
  panel.hidden = true;
  document.getElementById('hud').hidden = true;
}
if (window.matchMedia('(max-width: 700px)').matches) panel.classList.add('collapsed');

// ---------------------------------------------------------------------
//  导出 PNG
// ---------------------------------------------------------------------
const exportBtn = document.getElementById('btn-export');
const exportRes = document.getElementById('export-res');
const progress = document.getElementById('progress');
const progressBar = progress.querySelector('i');

function exportSize() {
  const v = exportRes.value;
  if (v === 'window') {
    const w = Math.min(3840, Math.round(canvas.clientWidth * 2));
    const h = Math.round((w * canvas.clientHeight) / canvas.clientWidth);
    return [w, h];
  }
  return v.split('x').map(Number);
}

async function renderStill(width, height, overrides = {}) {
  const s = sceneState();
  const opts = { ...EXPORT_OPTS, ...overrides, width, height };
  return renderer.renderStill(s, opts, (p) => {
    progressBar.style.width = (p * 100).toFixed(1) + '%';
  });
}

exportBtn.addEventListener('click', async () => {
  if (state.exporting) return;
  state.exporting = true;
  exportBtn.disabled = true;
  exportBtn.textContent = '正在渲染…';
  progress.hidden = false;
  try {
    const [w, h] = exportSize();
    const px = await renderStill(w, h);
    const blob = await pixelsToPNG(px, w, h);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    a.download = `gargantua-${w}x${h}-${ts}.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  } catch (e) {
    console.error(e);
    alert('导出失败：' + e.message);
  } finally {
    state.exporting = false;
    exportBtn.disabled = false;
    exportBtn.textContent = '导出当前画面为 PNG';
    progress.hidden = true;
    progressBar.style.width = '0%';
  }
});

// 供自动化截图脚本调用：渲染一张静帧并返回 PNG 的 dataURL
window.__bh = {
  params: P,
  state,
  async capture({ width = 640, height = 360, ...overrides } = {}) {
    const px = await renderStill(width, height, overrides);
    const blob = await pixelsToPNG(px, width, height);
    return new Promise((res) => {
      const fr = new FileReader();
      fr.onload = () => res(fr.result);
      fr.readAsDataURL(blob);
    });
  },
  ready: false,
};

// ---------------------------------------------------------------------
//  鼠标 / 触摸交互：拖动旋转、滚轮或双指缩放
// ---------------------------------------------------------------------
const pointers = new Map();
let pinchStart = 0, pinchDist0 = 0;
function markInteract() { state.interactingUntil = performance.now() + 250; }

canvas.addEventListener('pointerdown', (e) => {
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    pinchStart = Math.hypot(a.x - b.x, a.y - b.y);
    pinchDist0 = P.dist;
  }
});
canvas.addEventListener('pointermove', (e) => {
  const p = pointers.get(e.pointerId);
  if (!p) return;
  const dx = e.clientX - p.x, dy = e.clientY - p.y;
  p.x = e.clientX; p.y = e.clientY;
  if (pointers.size === 1) {
    const k = 0.25 * (P.fov / 52);
    P.azim = (((P.azim - dx * k) % 360) + 360) % 360;
    P.incl = Math.min(180, Math.max(0, P.incl - dy * k));
    syncUI('azim'); syncUI('incl');
  } else if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    if (pinchStart > 0) setDist(pinchDist0 * (pinchStart / d));
  }
  markInteract();
});
const endPointer = (e) => { pointers.delete(e.pointerId); pinchStart = 0; };
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  setDist(P.dist * Math.exp(e.deltaY * 0.0012));
  markInteract();
}, { passive: false });

function setDist(d) {
  const def = inputs.dist.def;
  P.dist = Math.min(def.max, Math.max(def.min, d));
  syncUI('dist');
}

// ---------------------------------------------------------------------
//  尺寸与主循环
// ---------------------------------------------------------------------
let outW = 0, outH = 0;
function resize() {
  const q = QUALITY[P.quality];
  const dpr = Math.min(window.devicePixelRatio || 1, q.dprMax);
  const w = qs.has('w') ? parseInt(qs.get('w')) : Math.round(canvas.clientWidth * dpr);
  const h = qs.has('h') ? parseInt(qs.get('h')) : Math.round(canvas.clientHeight * dpr);
  outW = Math.max(16, w); outH = Math.max(16, h);
  canvas.width = outW; canvas.height = outH;
}
new ResizeObserver(resize).observe(canvas);
resize();

const hud = document.getElementById('hud');
let last = performance.now(), fpsAvg = 0, frames = 0, lastHud = 0, lastKey = '';
const TIME_SCALE = 12; // 每秒推进的坐标时间（M）；r = 6 处轨道周期约 92M ≈ 7.7 秒

function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (state.exporting) return;
  if (!state.paused) state.time += dt * P.speed * TIME_SCALE;

  let q = QUALITY[P.quality];
  const interacting = now < state.interactingUntil;
  // 高画质档在拖动视角时临时降低分辨率，松手后恢复
  if (P.quality === 'high' && interacting) q = { ...QUALITY.balanced, scale: 0.5 };

  // 参数或视角变化时清空时间累积；只有盘在转动时，给新帧一个最小权重
  const key = JSON.stringify([P, state.showDisk, state.showSky, outW, outH, q.scale, q.maxSteps]);
  const reset = key !== lastKey;
  lastKey = key;
  const animating = !state.paused && P.speed > 0;
  const n = renderer.renderFrame(sceneState(), q, outW, outH, { reset, minWeight: animating ? 0.2 : 0 });

  frames++;
  fpsAvg = fpsAvg ? fpsAvg * 0.92 + (1 / Math.max(dt, 1e-3)) * 0.08 : 1 / Math.max(dt, 1e-3);
  if (now - lastHud > 400) {
    lastHud = now;
    const sw = Math.round(outW * q.scale), sh = Math.round(outH * q.scale);
    const acc = animating ? '' : ` · 已累积 ${n} 帧`;
    hud.textContent = `${fpsAvg.toFixed(0)} FPS · 内部分辨率 ${sw}×${sh}${acc} · 距离 ${P.dist.toFixed(1)}M · 倾角 ${P.incl.toFixed(0)}°`;
  }
  if (frames === 2) window.__bh.ready = true;
}
requestAnimationFrame(frame);
