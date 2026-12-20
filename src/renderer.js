// WebGL2 渲染器：黑洞光线追踪 → HDR 浮点缓冲 → 泛光 → AgX 色调映射
import vertSrc from './shaders/fullscreen.vert?raw';
import bhSrc from './shaders/blackhole.frag?raw';
import downSrc from './shaders/bloom_down.frag?raw';
import upSrc from './shaders/bloom_up.frag?raw';
import compSrc from './shaders/composite.frag?raw';
import accSrc from './shaders/accumulate.frag?raw';
import { buildBlackbodyLUT, blackbodyLuminance } from './blackbody.js';

const BLOOM_LEVELS = 6;
// 基准曝光：让盘最亮处（蓝移一侧）接近白色，而背离一侧明显变暗变红
const EXPOSURE_BASE = 0.3;

function compile(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error('着色器编译失败：\n' + log);
  }
  return sh;
}

function program(gl, vs, fsSrc) {
  const p = gl.createProgram();
  gl.attachShader(p, vs);
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fsSrc));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    throw new Error('着色器链接失败：\n' + gl.getProgramInfoLog(p));
  }
  // 缓存 uniform 位置
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  const loc = {};
  for (let i = 0; i < n; i++) {
    const info = gl.getActiveUniform(p, i);
    loc[info.name] = gl.getUniformLocation(p, info.name);
  }
  return { p, loc };
}

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', {
      antialias: false,
      alpha: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: true, // 便于截图脚本读取画布
      powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('你的浏览器不支持 WebGL2，无法运行本渲染器。请使用新版 Chrome / Edge / Firefox / Safari。');
    this.gl = gl;

    const hasFloat = gl.getExtension('EXT_color_buffer_float');
    const hasHalf = hasFloat || gl.getExtension('EXT_color_buffer_half_float');
    if (!hasHalf) throw new Error('当前设备不支持渲染到浮点纹理（EXT_color_buffer_float），无法进行 HDR 渲染。');

    const vs = compile(gl, gl.VERTEX_SHADER, vertSrc);
    this.progBH = program(gl, vs, bhSrc);
    this.progDown = program(gl, vs, downSrc);
    this.progUp = program(gl, vs, upSrc);
    this.progComp = program(gl, vs, compSrc);
    this.progAcc = program(gl, vs, accSrc);
    this.vao = gl.createVertexArray();

    // 黑体色度查找表
    const lut = buildBlackbodyLUT(256);
    this.lutTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.lutTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, 256, 1, 0, gl.RGBA, gl.FLOAT, lut);
    this.setTexParams(gl.LINEAR);

    this.targets = null; // 实时渲染目标
  }

  setTexParams(filter) {
    const gl = this.gl;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  createTarget(w, h, internal = null) {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    if (internal === 'rgba8') {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    }
    this.setTexParams(gl.LINEAR);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const st = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    if (st !== gl.FRAMEBUFFER_COMPLETE) throw new Error('帧缓冲不完整：' + st);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { tex, fb, w, h };
  }

  deleteTarget(t) {
    if (!t) return;
    this.gl.deleteTexture(t.tex);
    this.gl.deleteFramebuffer(t.fb);
  }

  createTargetSet(sceneW, sceneH, outW, outH, withOutput = false) {
    const set = { scene: this.createTarget(sceneW, sceneH), bloom: [], out: null };
    // 泛光链基于输出分辨率的一半
    let w = Math.max(1, outW >> 1), h = Math.max(1, outH >> 1);
    for (let i = 0; i < BLOOM_LEVELS; i++) {
      set.bloom.push(this.createTarget(w, h));
      w = Math.max(1, w >> 1);
      h = Math.max(1, h >> 1);
    }
    if (withOutput) set.out = this.createTarget(outW, outH, 'rgba8');
    else {
      // 时间累积用的两张历史缓冲（乒乓交替）
      set.acc = [this.createTarget(sceneW, sceneH), this.createTarget(sceneW, sceneH)];
      set.accIndex = 0;
      set.accCount = 0;
    }
    set.sceneW = sceneW; set.sceneH = sceneH; set.outW = outW; set.outH = outH;
    return set;
  }

  deleteTargetSet(set) {
    if (!set) return;
    this.deleteTarget(set.scene);
    set.bloom.forEach((t) => this.deleteTarget(t));
    this.deleteTarget(set.out);
    if (set.acc) set.acc.forEach((t) => this.deleteTarget(t));
  }

  ensureTargets(sceneW, sceneH, outW, outH) {
    const t = this.targets;
    if (t && t.sceneW === sceneW && t.sceneH === sceneH && t.outW === outW && t.outH === outH) return;
    this.deleteTargetSet(t);
    this.targets = this.createTargetSet(sceneW, sceneH, outW, outH);
  }

  // ---- 场景（黑洞）通道 ----
  // rect: 可选的 [x, y, w, h] 剪裁区域，用于分块渲染
  drawScene(target, s, opts, rect = null) {
    const gl = this.gl;
    const { p, loc } = this.progBH;
    gl.useProgram(p);
    gl.bindVertexArray(this.vao);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fb);
    gl.viewport(0, 0, target.w, target.h);
    if (rect) {
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(rect[0], rect[1], rect[2], rect[3]);
    }
    gl.disable(gl.BLEND);

    gl.uniform2f(loc.u_resolution, target.w, target.h);
    gl.uniform3fv(loc.u_camPos, s.cam.pos);
    gl.uniform3fv(loc.u_camRight, s.cam.right);
    gl.uniform3fv(loc.u_camUp, s.cam.up);
    gl.uniform3fv(loc.u_camFwd, s.cam.fwd);
    gl.uniform1f(loc.u_tanHalfFov, Math.tan((s.fov * Math.PI) / 360));
    gl.uniform1f(loc.u_obsFactor, Math.sqrt(1 - 2 / s.dist));
    gl.uniform1f(loc.u_time, s.time);
    gl.uniform1f(loc.u_diskIn, s.diskIn);
    gl.uniform1f(loc.u_diskOut, s.diskOut);
    gl.uniform1f(loc.u_diskBright, s.diskBright);
    gl.uniform1f(loc.u_diskTemp, s.diskTemp);
    gl.uniform1f(loc.u_diskTempLum, blackbodyLuminance(s.diskTemp) / blackbodyLuminance(6500));
    gl.uniform1f(loc.u_doppler, s.doppler);
    gl.uniform1f(loc.u_starBright, s.starBright);
    gl.uniform1f(loc.u_stepScale, opts.stepScale);
    gl.uniform1i(loc.u_maxSteps, opts.maxSteps);
    gl.uniform1i(loc.u_spp, opts.spp);
    gl.uniform1f(loc.u_seed, opts.seed || 0);
    gl.uniform1i(loc.u_jitter, opts.jitter ? 1 : 0);
    gl.uniform1i(loc.u_flags, (s.showDisk ? 1 : 0) | (s.showSky ? 2 : 0) | (s.debug ? 4 : 0));
    gl.uniform3fv(loc.u_galDir, s.galDir);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.lutTex);
    gl.uniform1i(loc.u_bbLUT, 0);

    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (rect) gl.disable(gl.SCISSOR_TEST);
  }

  // ---- 泛光 ----
  drawBloom(set, srcTarget = set.scene) {
    const gl = this.gl;
    gl.bindVertexArray(this.vao);
    // 降采样
    gl.useProgram(this.progDown.p);
    gl.disable(gl.BLEND);
    let src = srcTarget;
    for (let i = 0; i < set.bloom.length; i++) {
      const dst = set.bloom[i];
      gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fb);
      gl.viewport(0, 0, dst.w, dst.h);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, src.tex);
      gl.uniform1i(this.progDown.loc.u_src, 0);
      gl.uniform2f(this.progDown.loc.u_srcTexel, 1 / src.w, 1 / src.h);
      gl.uniform1i(this.progDown.loc.u_karis, i === 0 ? 1 : 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      src = dst;
    }
    // 升采样并叠加
    gl.useProgram(this.progUp.p);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    for (let i = set.bloom.length - 1; i > 0; i--) {
      const s = set.bloom[i], d = set.bloom[i - 1];
      gl.bindFramebuffer(gl.FRAMEBUFFER, d.fb);
      gl.viewport(0, 0, d.w, d.h);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, s.tex);
      gl.uniform1i(this.progUp.loc.u_src, 0);
      gl.uniform2f(this.progUp.loc.u_srcTexel, 1 / s.w, 1 / s.h);
      gl.uniform1f(this.progUp.loc.u_radius, 1.0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.disable(gl.BLEND);
  }

  // ---- 合成到屏幕（或导出用的 8 位缓冲）----
  drawComposite(set, s, toFb = null, srcTarget = set.scene) {
    const gl = this.gl;
    const { p, loc } = this.progComp;
    gl.useProgram(p);
    gl.bindVertexArray(this.vao);
    gl.bindFramebuffer(gl.FRAMEBUFFER, toFb ? toFb.fb : null);
    gl.viewport(0, 0, set.outW, set.outH);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, srcTarget.tex);
    gl.uniform1i(loc.u_scene, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, set.bloom[0].tex);
    gl.uniform1i(loc.u_bloom, 1);
    // 升采样叠加了 BLOOM_LEVELS 级，取平均
    gl.uniform1f(loc.u_bloomStrength, (s.bloom * 0.12) / BLOOM_LEVELS);
    gl.uniform1i(loc.u_useBloom, s.bloom > 0 ? 1 : 0);
    gl.uniform1f(loc.u_exposure, s.exposure * EXPOSURE_BASE);
    gl.uniform2f(loc.u_resolution, set.outW, set.outH);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.activeTexture(gl.TEXTURE0);
  }

  // 实时渲染一帧
  // taa: { reset: 视角或参数是否变化, minWeight: 动画进行时新帧的最小权重 }
  renderFrame(s, quality, outW, outH, taa = { reset: true, minWeight: 1 }) {
    const gl = this.gl;
    const sw = Math.max(16, Math.round(outW * quality.scale));
    const sh = Math.max(16, Math.round(outH * quality.scale));
    this.ensureTargets(sw, sh, outW, outH);
    const t = this.targets;
    if (taa.reset) t.accCount = 0;
    this.frameIndex = (this.frameIndex || 0) + 1;
    this.drawScene(t.scene, s, { ...quality, jitter: true, seed: this.frameIndex % 1024 });

    // 累积
    const hist = t.acc[t.accIndex], dst = t.acc[1 - t.accIndex];
    const w = Math.max(1 / (t.accCount + 1), taa.minWeight);
    const { p, loc } = this.progAcc;
    gl.useProgram(p);
    gl.bindVertexArray(this.vao);
    gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fb);
    gl.viewport(0, 0, dst.w, dst.h);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, t.scene.tex);
    gl.uniform1i(loc.u_cur, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, hist.tex);
    gl.uniform1i(loc.u_hist, 1);
    gl.uniform1f(loc.u_weight, w);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.activeTexture(gl.TEXTURE0);
    t.accIndex = 1 - t.accIndex;
    t.accCount = Math.min(t.accCount + 1, 4096);

    this.drawBloom(t, dst);
    this.drawComposite(t, s, null, dst);
    return t.accCount;
  }

  // 高质量离线渲染（分块 + 多重采样），返回 RGBA8 像素
  // onProgress(0..1)；每块之间让出主线程，避免浏览器/驱动判定 GPU 卡死
  async renderStill(s, opts, onProgress) {
    const gl = this.gl;
    const { width, height } = opts;
    const set = this.createTargetSet(width, height, width, height, true);
    const band = opts.bandHeight || 64;
    const total = Math.ceil(height / band);
    for (let i = 0; i < total; i++) {
      const y = i * band;
      this.drawScene(set.scene, s, opts, [0, y, width, Math.min(band, height - y)]);
      // 等待 GPU 完成这一块
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      await waitSync(gl, sync);
      gl.deleteSync(sync);
      onProgress && onProgress((i + 1) / total);
    }
    this.drawBloom(set);
    this.drawComposite(set, s, set.out);
    gl.bindFramebuffer(gl.FRAMEBUFFER, set.out.fb);
    const px = new Uint8Array(width * height * 4);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, px);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.deleteTargetSet(set);
    return px;
  }
}

function waitSync(gl, sync) {
  return new Promise((resolve) => {
    const check = () => {
      const r = gl.clientWaitSync(sync, 0, 0);
      if (r === gl.TIMEOUT_EXPIRED) setTimeout(check, 4);
      else resolve();
    };
    check();
  });
}

// 把自下而上的 RGBA 像素翻转并编码成 PNG Blob
export async function pixelsToPNG(px, w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(w, h);
  const row = w * 4;
  for (let y = 0; y < h; y++) {
    img.data.set(px.subarray((h - 1 - y) * row, (h - y) * row), y * row);
  }
  ctx.putImageData(img, 0, 0);
  return new Promise((resolve) => c.toBlob(resolve, 'image/png'));
}
