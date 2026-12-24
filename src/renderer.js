// =====================================================================
//  WebGL2 渲染管线
//
//  烘焙（启动时 / 按需）   天空立方体贴图；盘面湍流的时间切片
//  每帧                   光线追踪（内部分辨率）→ 天空着色 + 时间累积（输出分辨率）
//                         → 泛光 → 合成
// =====================================================================
import vertSrc from './shaders/fullscreen.vert?raw';
import noiseSrc from './shaders/noise.glsl?raw';
import gasSrc from './shaders/gas.glsl?raw';
import bakeDiskSrc from './shaders/bake_disk.frag?raw';
import mipSrc from './shaders/mip.frag?raw';
import bakeDetailSrc from './shaders/bake_detail.frag?raw';
import bakeSkySrc from './shaders/bake_sky.frag?raw';
import traceSrc from './shaders/trace.frag?raw';
import resolveSrc from './shaders/resolve.frag?raw';
import downSrc from './shaders/bloom_down.frag?raw';
import upSrc from './shaders/bloom_up.frag?raw';
import compSrc from './shaders/composite.frag?raw';
import { buildBlackbodyLUT } from './blackbody.js';
import { outerHorizon, isco, photonOrbit, captureMargin, spinRefine, circularEL } from './kerr.js';

const HEAD = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DArray;
precision highp samplerCube;
const float PI = 3.14159265358979;
const float TAU = 6.28318530717959;
`;
const BLOOM_LEVELS = 7;
const SKY_SIZE = 2048;

// 盘面切片：间隔 Δt、层数、分辨率
const SLICE_DT = 12;
const SLICE_LAYERS = 11;
const LOOKBACK = 78;          // 高阶像里能看到的最早时刻（相对主像）

// 天空布局：银河面、银心、几处远星系（近似放在默认机位黑洞的背后）
export const SKY = { galN: null, galC: null, galaxies: null };   // 由 scene.js 填入

function halton(i, b) { let f = 1, r = 0; while (i > 0) { f /= b; r += f * (i % b); i = Math.floor(i / b); } return r; }

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', {
      antialias: false, alpha: false, depth: false, stencil: false,
      preserveDrawingBuffer: false, powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('这个浏览器不支持 WebGL2。请使用新版 Chrome 或 Edge。');
    this.gl = gl;
    this.compileAll();
  }

  // 首次打开：等浏览器在后台并行编译完着色器，期间页面不卡住
  async ready() {
    const gl = this.gl, ext = gl.getExtension('KHR_parallel_shader_compile');
    const all = Object.values(this.prog);
    while (ext && !gl.isContextLost() && !all.every((q) => gl.getProgramParameter(q.p, ext.COMPLETION_STATUS_KHR))) {
      await new Promise((ok) => setTimeout(ok, 30));
    }
    this.createResources();
  }

  // 上下文丢失并恢复后调用：重新创建所有 GPU 资源
  init() { this.compileAll(); this.createResources(); }

  // 一次提交全部着色器，先不查询结果：查询会迫使浏览器逐个排队编译
  compileAll() {
    const gl = this.gl;
    if (!gl.getExtension('EXT_color_buffer_float')) throw new Error('当前显卡不支持浮点渲染目标（EXT_color_buffer_float）。');
    gl.getExtension('OES_texture_float_linear');
    this.aniso = gl.getExtension('EXT_texture_filter_anisotropic');
    this.timer = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    this.queries = [];
    this.gpuMs = 0;
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    this.gpuName = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : '未知';

    const vs = this.compile(gl.VERTEX_SHADER, vertSrc);
    this.prog = {
      sky: this.program(vs, HEAD + noiseSrc + bakeSkySrc),
      disk: this.program(vs, HEAD + noiseSrc + gasSrc + bakeDiskSrc),
      mip: this.program(vs, HEAD + mipSrc),
      detail: this.program(vs, HEAD + noiseSrc + bakeDetailSrc),
      trace: this.program(vs, HEAD + gasSrc + traceSrc),
      resolve: this.program(vs, HEAD + noiseSrc + resolveSrc),
      down: this.program(vs, HEAD + downSrc),
      up: this.program(vs, HEAD + upSrc),
      comp: this.program(vs, HEAD + compSrc),
    };
  }

  createResources() {
    const gl = this.gl;
    for (const q of Object.values(this.prog)) this.finishProgram(q);
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);

    this.lut = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.lut);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, 512, 1, 0, gl.RGBA, gl.FLOAT, buildBlackbodyLUT(512));
    this.params(gl.TEXTURE_2D, gl.LINEAR, gl.LINEAR);

    // 微细节纹理
    const n = 1024;
    this.detail = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.detail);
    gl.texStorage2D(gl.TEXTURE_2D, 11, gl.R8, n, n);
    this.params(gl.TEXTURE_2D, gl.LINEAR_MIPMAP_LINEAR, gl.LINEAR, gl.REPEAT, gl.REPEAT);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.detail, 0);
    gl.viewport(0, 0, n, n);
    this.use(this.prog.detail, {});
    this.tri();
    gl.deleteFramebuffer(fb);
    gl.bindTexture(gl.TEXTURE_2D, this.detail);
    gl.generateMipmap(gl.TEXTURE_2D);

    this.live = null;
    this.skyTex = null;
    this.bakers = [];
    this.frameNo = 0;
  }

  // ---- 小工具 ----
  compile(type, src) {
    const gl = this.gl, sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    return sh;
  }
  program(vs, src) {
    const gl = this.gl, p = gl.createProgram(), fs = this.compile(gl.FRAGMENT_SHADER, src);
    gl.attachShader(p, vs);
    gl.attachShader(p, fs);
    gl.linkProgram(p);
    return { p, vs, fs, types: null };
  }
  finishProgram(q) {
    const gl = this.gl, { p, vs, fs } = q;
    if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) {
      const log = [vs, fs].map((sh) => gl.getShaderInfoLog(sh)).join('') + gl.getProgramInfoLog(p);
      throw new Error('着色器编译失败：\n' + log);
    }
    const types = q.types = new Map(), n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) || 0;
    for (let i = 0; i < n; i++) {
      const u = gl.getActiveUniform(p, i);
      types.set(u.name.replace('[0]', ''), { loc: gl.getUniformLocation(p, u.name), type: u.type });
    }
  }
  use(prog, values) {
    const gl = this.gl;
    gl.useProgram(prog.p);
    let unit = 0;
    for (const [name, { loc, type }] of prog.types) {
      const v = values[name];
      if (v === undefined) throw new Error('缺少 uniform：' + name);
      switch (type) {
        case gl.FLOAT: gl.uniform1f(loc, v); break;
        case gl.INT: gl.uniform1i(loc, v); break;
        case gl.FLOAT_VEC2: gl.uniform2fv(loc, v); break;
        case gl.FLOAT_VEC3: gl.uniform3fv(loc, v); break;
        case gl.FLOAT_VEC4: gl.uniform4fv(loc, v); break;
        default: {
          const target = type === gl.SAMPLER_CUBE ? gl.TEXTURE_CUBE_MAP : type === gl.SAMPLER_2D_ARRAY ? gl.TEXTURE_2D_ARRAY : gl.TEXTURE_2D;
          gl.activeTexture(gl.TEXTURE0 + unit);
          gl.bindTexture(target, v);
          gl.uniform1i(loc, unit++);
        }
      }
    }
  }
  tri() { this.gl.drawArrays(this.gl.TRIANGLES, 0, 3); }
  params(target, min, mag, wrapS, wrapT) {
    const gl = this.gl;
    gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, min);
    gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, mag);
    gl.texParameteri(target, gl.TEXTURE_WRAP_S, wrapS || gl.CLAMP_TO_EDGE);
    gl.texParameteri(target, gl.TEXTURE_WRAP_T, wrapT || gl.CLAMP_TO_EDGE);
  }
  target(w, h, formats, filter) {
    const gl = this.gl, fb = gl.createFramebuffer(), tex = [];
    for (const f of formats) {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texStorage2D(gl.TEXTURE_2D, 1, f, w, h);
      this.params(gl.TEXTURE_2D, filter || gl.LINEAR, filter || gl.LINEAR);
      tex.push(t);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    tex.forEach((t, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0));
    gl.drawBuffers(tex.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE && !gl.isContextLost()) throw new Error('无法创建渲染目标（显存不足？）');
    return { w, h, tex, fb };
  }
  free(t) {
    if (!t) return;
    t.tex.forEach((x) => this.gl.deleteTexture(x));
    this.gl.deleteFramebuffer(t.fb);
  }
  bind(t, w, h) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, t ? t.fb : null);
    gl.viewport(0, 0, w ?? t.w, h ?? t.h);
  }

  // ---- 天空烘焙：分块提交，避免单次绘制过长 ----
  bakeSky(size = SKY_SIZE) {
    const gl = this.gl;
    if (this.skyTex) gl.deleteTexture(this.skyTex);
    this.skyTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, this.skyTex);
    gl.texStorage2D(gl.TEXTURE_CUBE_MAP, Math.log2(size) + 1, gl.R11F_G11F_B10F, size, size);
    this.params(gl.TEXTURE_CUBE_MAP, gl.LINEAR_MIPMAP_LINEAR, gl.LINEAR);
    if (this.aniso) gl.texParameterf(gl.TEXTURE_CUBE_MAP, this.aniso.TEXTURE_MAX_ANISOTROPY_EXT, 16);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.viewport(0, 0, size, size);
    gl.enable(gl.SCISSOR_TEST);
    for (let f = 0; f < 6; f++) {
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_CUBE_MAP_POSITIVE_X + f, this.skyTex, 0);
      this.use(this.prog.sky, { u_face: f, u_galN: SKY.galN, u_galC: SKY.galC, u_gx: SKY.galaxies.flat(), u_bbLUT: this.lut });
      const n = 4, s = size / n;
      for (let i = 0; i < n * n; i++) { gl.scissor((i % n) * s, Math.floor(i / n) * s, s, s); this.tri(); gl.flush(); }
    }
    gl.disable(gl.SCISSOR_TEST);
    gl.deleteFramebuffer(fb);
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, this.skyTex);
    gl.generateMipmap(gl.TEXTURE_CUBE_MAP);
  }

  // ---- 盘面切片 ----
  baker(index) { return (this.bakers[index] ??= new DiskBaker(this)); }

  // ---- 一组渲染目标 ----
  makeSet(w, h, out8 = false) {
    const gl = this.gl;
    const set = {
      w, h, g: this.target(w, h, [gl.RGBA16F, gl.RGBA32F], gl.NEAREST),
      hist: [0, 1].map(() => this.target(w, h, [gl.RGBA16F])), cur: 0, bloom: [], count: 0,
      out: out8 ? this.target(w, h, [gl.RGBA8]) : null,
    };
    // G 缓冲的阴影通道需要线性采样
    let bw = w, bh = h;
    for (let i = 0; i < BLOOM_LEVELS; i++) {
      bw = Math.max(1, bw >> 1); bh = Math.max(1, bh >> 1);
      set.bloom.push(this.target(bw, bh, [gl.R11F_G11F_B10F]));
    }
    return set;
  }
  freeSet(s) {
    if (!s) return;
    [s.g, ...s.hist, ...s.bloom, s.out].forEach((t) => this.free(t));
  }

  uniformsFor(scene, view, baker) {
    const a = view.a, rin = view.rin, el = circularEL(isco(a), a);
    const c = view.cam;
    return {
      u_a: a, u_rp: outerHorizon(a), u_isco: isco(a), u_plungeEL: [el.E, el.L],
      u_camX: c.x, u_camR: c.r, u_pU: c.pU, u_pR: c.pR, u_pT: c.pT, u_pF: c.pF,
      u_proj: view.proj, u_ph: photonOrbit(a), u_capture: captureMargin(a) * Math.min(Math.max((c.r - 2) / 4, 0.12), 1), u_rEsc: Math.max(2 * c.r, 60),
      u_disk: baker.tex, u_bbLUT: this.lut, u_detail: this.detail, u_lnr: baker.lnr, u_slice: [SLICE_DT, baker.kmin, baker.kmax, SLICE_LAYERS],
      u_texel: (baker.lnr[1] - baker.lnr[0]) / baker.size,
      u_time: scene.time, u_rin: rin, u_rout: scene.rout, u_thick: scene.thick,
      u_bright: scene.diskBright, u_temp: scene.diskTemp, u_doppler: scene.doppler, u_opacity: scene.opacity, u_gamma: scene.gamma,
      u_flags: (scene.showDisk ? 1 : 0) | (scene.debug || 0),
      u_sky: this.skyTex, u_stars: scene.showSky ? scene.starBright : 0,
    };
  }

  // 追踪 + 累积一个子帧。q = { scale, h, maxSteps, sub, ringSS }
  *subframe(set, scene, q, { reset, maxW, clip, bands = 1 }) {
    const gl = this.gl;
    const iw = Math.max(16, Math.round(set.w * q.scale)), ih = Math.max(16, Math.round(set.h * q.scale));
    const n = this.frameNo++;
    if (reset) set.count = 0;
    const j = (n % 1024) + 1;
    const jitter = [halton(j, 2) - 0.5, halton(j, 3) - 0.5];
    const views = scene.views.map((v, i) => {
      const x0 = Math.round(v.rect[0] * iw), x1 = Math.round((v.rect[0] + v.rect[2]) * iw);
      const X0 = Math.round(v.rect[0] * set.w), X1 = Math.round((v.rect[0] + v.rect[2]) * set.w);
      return {
        U: { ...this.uniformsFor(scene, v, this.baker(i)), u_jitter: jitter, u_noise: (n * 0.61803398875) % 1,
             u_h: q.h * spinRefine(v.a), u_maxSteps: Math.round(q.maxSteps / spinRefine(v.a)), u_sub: q.sub, u_ringSS: q.ringSS },
        inR: [x0, 0, x1 - x0, ih], outR: [X0, 0, X1 - X0, set.h],
      };
    });
    gl.disable(gl.BLEND);
    for (const v of views) {
      for (let b = 0; b < bands; b++) {
        const y0 = Math.floor((ih * b) / bands), y1 = Math.floor((ih * (b + 1)) / bands);
        this.bind(set.g, iw, ih);
        gl.enable(gl.SCISSOR_TEST);
        gl.scissor(v.inR[0], y0, v.inR[2], y1 - y0);
        this.use(this.prog.trace, { ...v.U, u_view: v.inR });
        this.tri();
        gl.disable(gl.SCISSOR_TEST);
        if (bands > 1) yield b;
      }
    }
    const src = set.hist[set.cur], dst = set.hist[1 - set.cur];
    for (const v of views) {
      this.bind(dst);
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(...v.outR);
      this.use(this.prog.resolve, {
        ...v.U, u_disk: set.g.tex[0], u_dir: set.g.tex[1], u_hist: src.tex[0], u_view: v.outR, u_viewIn: v.inR,
        u_reset: set.count === 0 ? 1 : 0, u_maxW: maxW, u_clip: clip ? 1 : 0,
      });
      this.tri();
      gl.disable(gl.SCISSOR_TEST);
    }
    set.cur = 1 - set.cur;
    set.count++;
    set.inScale = [iw / set.w, ih / set.h];
  }

  post(set, scene, toOut) {
    const gl = this.gl, { down, up, comp } = this.prog;
    let src = set.hist[set.cur];
    const strength = scene.bloom;
    if (strength > 0) {
      for (let i = 0; i < set.bloom.length; i++) {
        const d = set.bloom[i];
        this.bind(d);
        this.use(down, { u_src: src.tex[0], u_srcTexel: [1 / src.w, 1 / src.h], u_karis: i === 0 ? 1 : 0, u_packed: i === 0 ? 1 : 0 });
        this.tri();
        src = d;
      }
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.CONSTANT_COLOR);
      for (let i = set.bloom.length - 1; i > 0; i--) {
        const s = set.bloom[i], d = set.bloom[i - 1];
        const k = 0.86;                                      // 每级略微衰减，光晕中心紧、外围散
        gl.blendColor(k, k, k, 1);
        this.bind(d);
        this.use(up, { u_src: s.tex[0], u_srcTexel: [1 / s.w, 1 / s.h], u_radius: 1 });
        this.tri();
      }
      gl.disable(gl.BLEND);
    }
    if (toOut) this.bind(set.out); else this.bind(null, set.w, set.h);
    this.use(comp, {
      u_scene: set.hist[set.cur].tex[0], u_bloom: set.bloom[0].tex[0], u_dir: set.g.tex[1], u_dirScale: set.inScale,
      u_bloomStrength: strength * 0.030, u_exposure: scene.exposure, u_fade: scene.fade ?? 1, u_resolution: [set.w, set.h],
    });
    this.tri();
  }

  prepare(scene, immediate, coarse) {
    if (!this.skyTex) this.bakeSky();
    scene.views.forEach((v, i) => this.baker(i).update(v, scene, immediate, coarse));
  }

  // ---- 实时一帧 ----
  frame(scene, q, w, h, { reset, maxW, clip, coarse }) {
    if (!this.live || this.live.w !== w || this.live.h !== h) {
      this.freeSet(this.live);
      this.live = this.makeSet(w, h);
      reset = true;
    }
    this.beginTimer();
    this.prepare(scene, false, coarse);
    for (const _ of this.subframe(this.live, scene, q, { reset, maxW, clip })) { /* 单块 */ }
    this.post(this.live, scene, false);
    this.endTimer();
    return this.live.count;
  }

  // ---- 离线静帧：多重采样、分块，每块之间等待显卡完成 ----
  // 传入 set 可复用渲染目标（逐帧录制时）
  async still(scene, { w, h, samples = 16, q, onProgress, set: reuse, toCanvas = false }) {
    const gl = this.gl, set = reuse || this.makeSet(w, h, !toCanvas);
    this.prepare(scene, true);
    const bands = Math.max(1, Math.ceil((w * h) / 700000));
    for (let s = 0; s < samples; s++) {
      for (const b of this.subframe(set, scene, { ...q, scale: 1 }, { reset: s === 0, maxW: 1e6, clip: false, bands })) {
        await this.fence();
        onProgress && onProgress((s + (b + 1) / bands) / samples);
      }
      if (bands === 1) await this.fence();
    }
    this.post(set, scene, !toCanvas);
    let px = null;
    if (!toCanvas) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, set.out.fb);
      px = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (!reuse) this.freeSet(set);
    return px;
  }
  fence() {
    const gl = this.gl, sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    return new Promise((res) => {
      const ch = new MessageChannel();
      ch.port1.onmessage = () => {
        const r = gl.isContextLost() ? gl.CONDITION_SATISFIED : gl.clientWaitSync(sync, 0, 0);
        if (r === gl.TIMEOUT_EXPIRED) ch.port2.postMessage(0); else { gl.deleteSync(sync); res(); }
      };
      ch.port2.postMessage(0);
    });
  }

  // ---- GPU 计时（用于自动调节分辨率）----
  beginTimer() {
    if (!this.timer) return;
    const gl = this.gl;
    while (this.queries.length && gl.getQueryParameter(this.queries[0], gl.QUERY_RESULT_AVAILABLE)) {
      const q = this.queries.shift();
      if (!gl.getParameter(this.timer.GPU_DISJOINT_EXT)) this.gpuMs = gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6;
      gl.deleteQuery(q);
    }
    if (this.queries.length > 4) { this.active = null; return; }
    this.active = gl.createQuery();
    gl.beginQuery(this.timer.TIME_ELAPSED_EXT, this.active);
  }
  endTimer() {
    if (!this.timer || !this.active) return;
    this.gl.endQuery(this.timer.TIME_ELAPSED_EXT);
    this.queries.push(this.active);
    this.active = null;
  }
}

// ---------------------------------------------------------------------
//  盘面切片的调度：窗口内的切片必须齐全；下一片提前分条烘焙，避免卡顿
// ---------------------------------------------------------------------
class DiskBaker {
  constructor(r) { this.r = r; this.key = ''; this.size = 0; this.slots = []; this.lnr = [0, 1]; }

  alloc(size) {
    const gl = this.r.gl;
    if (this.tex) { gl.deleteTexture(this.tex); this.fbs.forEach((f) => gl.deleteFramebuffer(f)); }
    this.size = size;
    this.tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.tex);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, Math.log2(size) + 1, gl.RG8, size, size, SLICE_LAYERS);
    this.r.params(gl.TEXTURE_2D_ARRAY, gl.LINEAR_MIPMAP_LINEAR, gl.LINEAR, gl.REPEAT, gl.CLAMP_TO_EDGE);
    this.fbs = [];
    for (let i = 0; i < SLICE_LAYERS; i++) {
      const fb = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, this.tex, 0, i);
      this.fbs.push(fb);
    }
    this.slots = new Array(SLICE_LAYERS).fill(null);
    this.pending = null;
  }

  update(view, scene, immediate, coarse) {
    const size = coarse ? 1024 : 2048;
    const key = [view.a.toFixed(4), scene.rout.toFixed(2)].join('|');
    if (size !== this.size && (key !== this.key || !coarse)) this.alloc(size);
    if (key !== this.key) { this.slots.fill(null); this.pending = null; this.key = key; }
    const a = view.a;
    this.lnr = [Math.log(outerHorizon(a) * 0.97), Math.log(scene.rout * 1.04)];
    const el = circularEL(isco(a), a);
    this.U = { u_a: a, u_rp: outerHorizon(a), u_isco: isco(a), u_plungeEL: [el.E, el.L], u_lnr: this.lnr };

    this.kmin = Math.floor((scene.time - LOOKBACK) / SLICE_DT);
    this.kmax = Math.min(Math.ceil((scene.time + scene.rout + 6) / SLICE_DT), this.kmin + SLICE_LAYERS - 1);
    const dirty = [];
    for (let k = this.kmin; k <= this.kmax; k++) {
      const s = mod(k, SLICE_LAYERS);
      if (this.slots[s] === k) continue;
      if (this.pending && this.pending.k === k) { this.draw(k, this.pending.y, this.size); this.pending = null; } else this.draw(k, 0, this.size);
      this.slots[s] = k;
      dirty.push(s);
    }
    // 预烘焙下一片（所在槽位必须已经不在窗口内）
    const nk = this.kmax + 1, ns = mod(nk, SLICE_LAYERS);
    if (!immediate && nk - this.kmin < SLICE_LAYERS && this.slots[ns] !== nk) {
      if (!this.pending || this.pending.k !== nk) { this.pending = { k: nk, y: 0 }; this.slots[ns] = null; }
      const step = this.size / 32;
      this.draw(nk, this.pending.y, this.pending.y + step);
      this.pending.y += step;
      if (this.pending.y >= this.size) { this.slots[ns] = nk; this.pending = null; dirty.push(ns); }
    }
    for (const s of dirty) this.mip(s);
  }

  mip(layer) {
    const gl = this.r.gl, T = gl.TEXTURE_2D_ARRAY, top = Math.log2(this.size);
    this.mipFb ??= gl.createFramebuffer();
    gl.disable(gl.BLEND);
    for (let l = 1; l <= top; l++) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.mipFb);
      gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, this.tex, l, layer);
      gl.viewport(0, 0, this.size >> l, this.size >> l);
      gl.bindTexture(T, this.tex);
      gl.texParameteri(T, gl.TEXTURE_BASE_LEVEL, l - 1);
      gl.texParameteri(T, gl.TEXTURE_MAX_LEVEL, l - 1);
      this.r.use(this.r.prog.mip, { u_src: this.tex, u_layer: layer });
      this.r.tri();
    }
    gl.bindTexture(T, this.tex);
    gl.texParameteri(T, gl.TEXTURE_BASE_LEVEL, 0);
    gl.texParameteri(T, gl.TEXTURE_MAX_LEVEL, top);
  }

  draw(k, y0, y1) {
    const gl = this.r.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbs[mod(k, SLICE_LAYERS)]);
    gl.viewport(0, 0, this.size, this.size);
    gl.disable(gl.BLEND);
    gl.enable(gl.SCISSOR_TEST);
    this.r.use(this.r.prog.disk, { ...this.U, u_time: k * SLICE_DT });
    const n = Math.max(1, Math.ceil((y1 - y0) / 256));
    for (let i = 0; i < n; i++) {
      const a = Math.round(y0 + ((y1 - y0) * i) / n), b = Math.round(y0 + ((y1 - y0) * (i + 1)) / n);
      gl.scissor(0, a, this.size, b - a);
      this.r.tri();
      if (n > 1) gl.flush();
    }
    gl.disable(gl.SCISSOR_TEST);
  }
}
const mod = (a, n) => ((a % n) + n) % n;

// 把自下而上的 RGBA 像素翻转并编码成 PNG
export async function pixelsToPNG(px, w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d'), img = ctx.createImageData(w, h), row = w * 4;
  for (let y = 0; y < h; y++) img.data.set(px.subarray((h - 1 - y) * row, (h - y) * row), y * row);
  for (let i = 3; i < img.data.length; i += 4) img.data[i] = 255;
  ctx.putImageData(img, 0, 0);
  return new Promise((r) => c.toBlob(r, 'image/png'));
}
