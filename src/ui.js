// 界面：只负责 DOM。状态与动作都由 main.js 提供的 app 对象给出。
import { DEFAULTS, PRESETS } from './scene.js';
import { outerHorizon, isco, photonOrbit } from './kerr.js';

const ICON = {
  fall: '<circle cx="8" cy="11" r="3.2"/><path d="M8 1v4.4M6 3.6l2 2 2-2"/>',
  split: '<circle cx="8" cy="8" r="6"/><path d="M8 1v14"/>',
  tune: '<path d="M2 4.5h7M12 4.5h2M2 11.5h2M7 11.5h7"/><circle cx="10.5" cy="4.5" r="1.5"/><circle cx="5.5" cy="11.5" r="1.5"/>',
  play: '<path d="M5 3l8 5-8 5z"/>', pause: '<path d="M5.5 3v10M10.5 3v10"/>',
  look: '<path d="M13 8a5 5 0 1 1-1.6-3.7M13 1.8v3h-3"/>', close: '<path d="M4 4l8 8M12 4l-8 8"/>', down: '<path d="M4 6l4 4 4-4"/>',
};
const icon = (n) => `<svg class="i" viewBox="0 0 16 16" aria-hidden="true">${ICON[n]}</svg>`;
const el = (tag, attrs = {}, html = '') => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) k.startsWith('on') ? e.addEventListener(k.slice(2), v) : e.setAttribute(k, v);
  e.innerHTML = html;
  return e;
};

const f0 = (v) => v.toFixed(0), f1 = (v) => v.toFixed(1), f2 = (v) => v.toFixed(2);
const COMMON = [
  { k: 'a', t: '自旋', min: 0, max: 0.99, step: 0.01, f: f2 },
  { k: 'incl', t: '倾角', min: 0, max: 180, step: 0.5, f: (v) => f1(v) + '°' },
  { k: 'dist', t: '距离', min: 6, max: 80, log: true, f: (v) => f1(v) + ' M' },
  { k: 'diskTemp', t: '盘温度', min: 4000, max: 18000, step: 100, f: (v) => f0(v) + ' K' },
  { k: 'diskBright', t: '盘亮度', min: 0, max: 3, step: 0.01, f: f2 },
  { k: 'doppler', t: '多普勒强度', min: 0, max: 1.5, step: 0.01, f: f2 },
  { k: 'bloom', t: '泛光', min: 0, max: 3, step: 0.01, f: f2 },
  { k: 'exposure', t: '曝光', min: 0.25, max: 4, log: true, f: f2 },
];
const MORE = [
  { k: 'azim', t: '方位', min: 0, max: 360, step: 0.5, f: (v) => f1(v) + '°' },
  { k: 'fov', t: '视场角', min: 15, max: 90, step: 0.5, f: (v) => f1(v) + '°' },
  { k: 'roll', t: '镜头倾斜', min: -45, max: 45, step: 0.5, f: (v) => f1(v) + '°' },
  { k: 'starBright', t: '星空亮度', min: 0, max: 3, step: 0.01, f: f2 },
  { k: 'rin', t: '盘内缘', min: 1, max: 3, step: 0.01, f: (v) => f2(v) + ' × ISCO' },
  { k: 'rout', t: '盘外缘', min: 10, max: 24, step: 0.5, f: (v) => f1(v) + ' M' },
  { k: 'thick', t: '盘厚度', min: 0.01, max: 0.05, step: 0.001, f: (v) => (v * 200).toFixed(1) + '%' },
  { k: 'speed', t: '时间流速', min: 0, max: 3, step: 0.01, f: (v) => f2(v) + ' ×' },
];
export const QUALITY_NAMES = { fast: '流畅', auto: '自动', high: '高画质' };

export function buildUI(root, app) {
  const sliders = [];
  const slider = (d) => {
    const row = el('label', { class: 'row' }, `<b>${d.t}</b><output></output>`);
    const inp = el('input', { type: 'range', min: d.log ? 0 : d.min, max: d.log ? 1000 : d.max, step: d.log ? 1 : d.step });
    const to = (p) => (d.log ? d.min * (d.max / d.min) ** (p / 1000) : +p);
    const from = (v) => (d.log ? (1000 * Math.log(v / d.min)) / Math.log(d.max / d.min) : v);
    inp.addEventListener('input', () => app.set(d.k, to(inp.value), true));
    inp.addEventListener('change', () => app.set(d.k, to(inp.value), false));
    inp.addEventListener('dblclick', () => app.set(d.k, DEFAULTS[d.k], false));
    row.append(inp);
    let last = null;
    sliders.push((P) => {
      const v = P[d.k], s = d.f(v);
      if (s === last) return;
      last = s;
      row.children[1].textContent = s;
      if (document.activeElement !== inp || Math.abs(to(inp.value) - v) > (d.max - d.min) * 0.002) inp.value = from(v);
      inp.style.setProperty('--p', `${(100 * (from(v) - inp.min)) / (inp.max - inp.min)}%`);
    });
    return row;
  };
  const toggle = (t, get, set) => {
    const b = el('button', { type: 'button', class: 'sw', role: 'switch', 'aria-label': t, onclick: () => { set(!get()); sync(); } });
    const row = el('div', { class: 'line' }, `<span>${t}</span>`);
    row.append(b);
    const sync = () => b.setAttribute('aria-checked', String(get()));
    sliders.push(sync);
    return row;
  };

  // ---- 底栏 ----
  const dock = el('nav', { class: 'dock', 'aria-label': '机位与功能' });
  const pb = PRESETS.map((p, i) => el('button', { type: 'button', title: `快捷键 ${i + 1}`, onclick: () => app.preset(p.id) }, p.name));
  const bCmp = el('button', { type: 'button', title: '自旋 0 / 0.9 对照（C）', onclick: () => app.compare() }, icon('split') + '<span class="act-t">自旋 0 / 0.9 对照</span>');
  const bFall = el('button', { type: 'button', title: '坠入（F）', onclick: () => app.fall() }, icon('fall') + '<span>坠入</span>');
  const bPar = el('button', { type: 'button', title: '参数（P）', 'aria-expanded': 'false', onclick: () => app.panel() }, icon('tune') + '<span class="act-t">参数</span>');
  dock.append(...pb, el('span', { class: 'sp' }), bCmp, bFall, bPar);

  // ---- 参数面板 ----
  const panel = el('aside', { class: 'panel hide', 'aria-label': '参数' });
  const spinNote = el('p', { class: 'note' });
  const seg = el('div', { class: 'seg', role: 'group', 'aria-label': '画质' });
  const segB = Object.entries(QUALITY_NAMES).map(([k, t]) => el('button', { type: 'button', onclick: () => app.set('quality', k) }, t));
  seg.append(...segB);
  const perf = el('p', { class: 'note' });
  COMMON.forEach((d, i) => { panel.append(slider(d)); if (i === 0) panel.append(spinNote); });
  panel.append(el('div', { class: 'row' }, '<b>画质</b>'), seg, perf, el('hr'));
  const more = el('div', { hidden: '' });
  const bMore = el('button', { type: 'button', class: 'more', 'aria-expanded': 'false', onclick: () => {
    more.hidden = !more.hidden;
    bMore.setAttribute('aria-expanded', String(!more.hidden));
    if (!more.hidden) bMore.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } }, `<span>更多</span>${icon('down')}`);
  more.append(...MORE.map(slider),
    toggle('吸积盘', () => app.S.showDisk, (v) => app.show('showDisk', v)),
    toggle('星空', () => app.S.showSky, (v) => app.show('showSky', v)),
    toggle('暂停转动', () => app.S.paused, (v) => app.pause(v)));
  const res = el('select', { 'aria-label': '导出尺寸' }, '<option value="1920x1080">1920 × 1080</option><option value="2560x1440">2560 × 1440</option><option value="3840x2160" selected>3840 × 2160</option>');
  const bExp = el('button', { type: 'button', class: 'act', onclick: () => app.exportPNG(...res.value.split('x').map(Number)) }, '导出 PNG');
  const lineE = el('div', { class: 'line' });
  lineE.append(res, bExp);
  const lineR = el('div', { class: 'line' });
  lineR.append(el('button', { type: 'button', class: 'act', onclick: () => app.reset() }, '恢复默认'));
  more.append(el('hr'), lineE, lineR, el('p', { class: 'note' }, 'H 隐藏界面　空格 暂停　1–5 机位<br>C 对照　F 坠入　P 参数　双击滑块复位'));
  panel.append(bMore, more);

  // ---- 坠入控制 ----
  const bar = el('div', { class: 'fall', hidden: '' });
  const bPlay = el('button', { type: 'button', 'aria-label': '播放或暂停', onclick: () => app.fallToggle() });
  const track = el('div', { class: 'track' });
  const scrub = el('input', { type: 'range', min: 0, max: 1000, step: 1, 'aria-label': '坠落时间轴' });
  scrub.addEventListener('input', () => app.fallScrub(scrub.value / 1000, true));
  scrub.addEventListener('change', () => app.fallScrub(scrub.value / 1000, false));
  const tick = el('i', { class: 'tick' });
  track.append(scrub, tick);
  const rOut = el('span', { class: 'r num' });
  bar.append(bPlay, track, rOut,
    el('button', { type: 'button', title: '回头或转回前方（B）', onclick: () => app.lookBack() }, icon('look') + '<span>回头</span>'),
    el('button', { type: 'button', title: '退出（Esc）', onclick: () => app.fallExit() }, icon('close') + '<span class="act-t">退出</span>'));
  const crossed = el('div', { class: 'crossed', 'aria-live': 'polite' }, '已越过事件视界');

  // ---- 对照标注 ----
  const cmp = el('div', { class: 'cmp', hidden: '' }, [0, 0.9].map((a) =>
    `<div>自旋 ${a}<small>视界 ${outerHorizon(a).toFixed(2)} M　盘内缘 ${isco(a).toFixed(2)} M</small></div>`).join(''));
  const hint = el('div', { class: 'hint' });
  root.append(cmp, dock, panel, bar, crossed, hint);

  let hintT = 0, playing = null;
  return {
    sync(P, S, info) {
      if (!panel.classList.contains('hide')) {
        sliders.forEach((f) => f(P));
        const s = `视界 ${outerHorizon(P.a).toFixed(3)}　ISCO ${isco(P.a).toFixed(3)}<br>光子轨道 ${photonOrbit(P.a).toFixed(3)} / ${photonOrbit(P.a, false).toFixed(3)}`;
        if (spinNote.innerHTML !== s) spinNote.innerHTML = s;
        segB.forEach((b, i) => b.classList.toggle('on', Object.keys(QUALITY_NAMES)[i] === P.quality));
        if (info && perf.innerHTML !== info) perf.innerHTML = info;
      }
      pb.forEach((b, i) => b.classList.toggle('on', S.preset === PRESETS[i].id && !S.compare));
      bCmp.classList.toggle('on', S.compare);
      dock.hidden = S.mode === 'fall';
      bar.hidden = S.mode !== 'fall';
      cmp.hidden = !S.compare || S.mode === 'fall';
    },
    syncFall(q, fall, isPlaying) {
      if (playing !== isPlaying) { playing = isPlaying; bPlay.innerHTML = icon(isPlaying ? 'pause' : 'play'); }
      const p = (1000 * Math.min(q.s, fall.fallTime)) / fall.fallTime;
      scrub.value = p;
      scrub.style.setProperty('--p', p / 10 + '%');
      tick.style.left = `calc(${(100 * fall.horizonAt) / fall.fallTime}% )`;
      rOut.textContent = `r ${q.r.toFixed(2)} M`;
      crossed.classList.toggle('on', q.inside && q.fade > 0.02);
    },
    endFall() { crossed.classList.remove('on'); },
    panel(v) { const hide = v === undefined ? !panel.classList.contains('hide') : !v; panel.classList.toggle('hide', hide); bPar.classList.toggle('on', !hide); bPar.setAttribute('aria-expanded', String(!hide)); },
    idle(v) { root.classList.toggle('idle', v); },
    hidden(v) { if (v === undefined) root.classList.toggle('off'); else root.classList.toggle('off', v); return root.classList.contains('off'); },
    hint(t, ms = 4000) { hint.textContent = t; hint.classList.add('on'); clearTimeout(hintT); hintT = setTimeout(() => hint.classList.remove('on'), ms); },
    exporting(p) { bExp.disabled = p !== null; bExp.textContent = p === null ? '导出 PNG' : `${Math.round(p * 100)}%`; },
  };
}
