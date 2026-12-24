// =====================================================================
//  天空着色 + 时间累积（在输出分辨率上进行）
//
//  光线追踪可以用较低的内部分辨率；天空方向是平滑场，插值到输出分辨率后再查星空，
//  所以星星始终是全分辨率锐利的。相邻像素方向之差给出透镜映射的雅可比矩阵，
//  星点按这个矩阵做各向异性滤波（EWA）：在爱因斯坦环附近自然拉成平滑的弧，
//  在强去放大区则平滑地退化为平均亮度，不闪烁。
// =====================================================================
uniform sampler2D u_disk;     // trace 输出 0
uniform sampler2D u_dir;      // trace 输出 1
uniform sampler2D u_hist;
uniform samplerCube u_sky;
uniform sampler2D u_bbLUT;
uniform vec4 u_view;          // 本视口在输出中的 xy 原点、zw 尺寸
uniform vec4 u_viewIn;        // 本视口在内部目标中的 xy 原点、zw 尺寸
uniform vec2 u_jitter;
uniform vec4 u_proj;
uniform vec4 u_pU, u_pR, u_pT, u_pF;
uniform float u_stars, u_doppler, u_gamma;
uniform float u_maxW;         // 历史权重上限
uniform int  u_reset;
uniform int  u_clip;          // 1 = 用邻域约束历史，防拖影
out vec4 fragColor;

vec3 starField(vec3 d, vec3 jx, vec3 jy, float N, float prob, float sig, int seed) {
  // 切平面里的协方差 C = σ² I + σp² J Jᵀ
  vec3 e1 = normalize(cross(d, abs(d.z) < 0.9 ? vec3(0, 0, 1) : vec3(1, 0, 0))), e2 = cross(d, e1);
  vec2 a = vec2(dot(jx, e1), dot(jx, e2)) * 0.55, b = vec2(dot(jy, e1), dot(jy, e2)) * 0.55;
  float cxx = sig * sig + a.x * a.x + b.x * b.x;
  float cyy = sig * sig + a.y * a.y + b.y * b.y;
  float cxy = a.x * a.y + b.x * b.y;
  float det = cxx * cyy - cxy * cxy;
  float big = sqrt(0.5 * (cxx + cyy + sqrt(max((cxx - cyy) * (cxx - cyy) + 4.0 * cxy * cxy, 0.0))));
  float fade = 1.0 - smoothstep(0.10, 0.20, big * N);     // 滤波核超过格子能覆盖的范围时淡出
  if (fade <= 0.0) return vec3(0.0);
  vec3 p = d * N, ip = floor(p - 0.5);
  vec3 c = vec3(0.0);
  for (int k = 0; k < 8; k++) {
    ivec3 cell = ivec3(ip) + ivec3(k & 1, (k >> 1) & 1, (k >> 2) & 1);
    vec3 h = hash3(cell + seed * 257);
    if (h.x > prob) continue;
    vec3 h2 = hash3(cell.zxy + seed * 131 + 77);
    vec3 s = vec3(cell) + 0.12 + 0.76 * h2;
    float R = length(s);
    if (abs(R - N) > 0.5) continue;
    vec3 q = s / R - d;
    vec2 u = vec2(dot(q, e1), dot(q, e2));
    float e = (cyy * u.x * u.x - 2.0 * cxy * u.x * u.y + cxx * u.y * u.y) / det;
    if (e > 24.0) continue;
    float L = 0.05 + 1.6 * pow(h.y, 9.0) + 14.0 * pow(h.y, 70.0);
    vec3 col = textureLod(u_bbLUT, vec2(clamp(log(mix(2.9, 14.0, h.z * h.z)) / log(40.0), 0.0, 1.0), 0.5), 0.0).rgb;
    c += col * L * exp(-0.5 * e);
  }
  return c * fade * sig * sig / sqrt(det);
}

vec4 dirAt(ivec2 p) {
  ivec2 lo = ivec2(u_viewIn.xy), hi = lo + ivec2(u_viewIn.zw) - 1;
  return texelFetch(u_dir, clamp(p, lo, hi), 0);
}
vec4 diskAt(ivec2 p) {
  ivec2 lo = ivec2(u_viewIn.xy), hi = lo + ivec2(u_viewIn.zw) - 1;
  return texelFetch(u_disk, clamp(p, lo, hi), 0);
}
float lum(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
vec3 comp(vec3 c) { return c / (1.0 + lum(c)); }
vec3 uncomp(vec3 c) { return c / max(1.0 - lum(c), 1e-3); }

vec4 cubicW(float t) {
  float t2 = t * t, t3 = t2 * t;
  return vec4(-0.5 * t3 + t2 - 0.5 * t, 1.5 * t3 - 2.5 * t2 + 1.0, -1.5 * t3 + 2.0 * t2 + 0.5 * t, 0.5 * t3 - 0.5 * t2);
}

void main() {
  vec2 px = gl_FragCoord.xy;
  vec2 rel = (px - u_view.xy) / u_view.zw;
  vec2 scale = u_viewIn.zw / u_view.zw;
  vec2 q = u_viewIn.xy + rel * u_viewIn.zw - u_jitter - 0.5;   // 以采样点为格点的坐标
  ivec2 i0 = ivec2(floor(q));
  vec2 f = q - floor(q);

  // ---- 天空方向与雅可比 ----
  vec4 d00 = dirAt(i0), d10 = dirAt(i0 + ivec2(1, 0)), d01 = dirAt(i0 + ivec2(0, 1)), d11 = dirAt(i0 + ivec2(1, 1));
  float v00 = dot(d00.xyz, d00.xyz), v10 = dot(d10.xyz, d10.xyz), v01 = dot(d01.xyz, d01.xyz), v11 = dot(d11.xyz, d11.xyz);
  vec4 wb = vec4((1.0 - f.x) * (1.0 - f.y), f.x * (1.0 - f.y), (1.0 - f.x) * f.y, f.x * f.y);
  vec4 ok = step(0.5, vec4(v00, v10, v01, v11));
  float nok = dot(ok, vec4(1.0));
  float hole = dot(wb, vec4(d00.w, d10.w, d01.w, d11.w));
  vec3 sky = vec3(0.0);
  if (nok > 0.5) {
    vec3 dir, jx, jy;
    if (nok > 3.5) {
      jx = mix(d10.xyz - d00.xyz, d11.xyz - d01.xyz, f.y);
      jy = mix(d01.xyz - d00.xyz, d11.xyz - d10.xyz, f.x);
      dir = d00.xyz * wb.x + d10.xyz * wb.y + d01.xyz * wb.z + d11.xyz * wb.w;
    } else {
      vec4 w = ok * (wb + 1e-3);
      dir = d00.xyz * w.x + d10.xyz * w.y + d01.xyz * w.z + d11.xyz * w.w;
      vec3 m = dir / dot(w, vec4(1.0));
      // 贴着阴影边缘：方向变化极快，用较大的各向同性足迹
      float e = max(max(length(d00.xyz - m) * ok.x, length(d10.xyz - m) * ok.y), max(length(d01.xyz - m) * ok.z, length(d11.xyz - m) * ok.w));
      e = max(e, 0.02);
      vec3 t1 = normalize(cross(normalize(m), vec3(0.31, 0.52, 0.79)));
      jx = t1 * e; jy = cross(normalize(m), t1) * e;
    }
    float ln = length(dir);
    dir /= max(ln, 1e-4);
    jx *= scale.x; jy *= scale.y;
    float spread = max(length(jx), length(jy));
    if (spread > 0.35) { float c = 0.35 / spread; jx *= c; jy *= c; }

    sky = textureGrad(u_sky, dir, jx, jy).rgb;
    sky += starField(dir, jx, jy, 46.0, 0.16, 3.2e-4, 21) * 1.5;
    sky += starField(dir, jx, jy, 17.0, 0.13, 4.0e-4, 22) * 4.0;

    // 观察者的频移：星光 ν_观察/ν_发出 = 1/E，黑体谱整体平移
    vec3 n = normalize(vec3((rel * 2.0 - 1.0) * u_proj.xy + u_proj.zw, 1.0));
    float E = -(u_pU - n.x * u_pR - n.y * u_pT - n.z * u_pF).x;
    float g = pow(clamp(1.0 / max(E, 1e-3), 0.05, 12.0), u_doppler);
    vec4 b0 = textureLod(u_bbLUT, vec2(log(7.0) / log(40.0), 0.5), 0.0);
    vec4 b1 = textureLod(u_bbLUT, vec2(clamp(log(7.0 * g) / log(40.0), 0.0, 1.0), 0.5), 0.0);
    // 亮度比与盘用同一条压缩曲线 u_gamma，否则回头看时红移的星光会全部沉进黑里
    sky *= b1.rgb / b0.rgb * pow(b1.a / b0.a, u_gamma) * u_stars * smoothstep(0.08, 0.2, g);
  }

  // ---- 盘：Catmull–Rom 重建，并按最近采样点的距离做时间上采样 ----
  vec4 cx = cubicW(f.x), cy = cubicW(f.y);
  vec4 bic = vec4(0.0), lo = vec4(1e9), hi = vec4(-1e9);
  for (int j = 0; j < 4; j++) for (int i = 0; i < 4; i++) {
    vec4 s = diskAt(i0 + ivec2(i - 1, j - 1));
    s.rgb = comp(s.rgb);
    bic += s * cx[i] * cy[j];
    if ((i == 1 || i == 2) && (j == 1 || j == 2)) { lo = min(lo, s); hi = max(hi, s); }
  }
  bic = clamp(bic, lo, hi);
  vec2 dn = (floor(q + 0.5) - q) / scale;
  vec4 nr = diskAt(ivec2(floor(q + 0.5)));
  nr.rgb = comp(nr.rgb);
  float beta = exp(-2.0 * dot(dn, dn));
  vec4 dk = mix(bic, nr, beta * 0.75);

  vec3 cur = comp(uncomp(dk.rgb) + clamp(dk.a, 0.0, 1.0) * sky);
  vec4 hist = u_reset == 1 ? vec4(0.0) : texelFetch(u_hist, ivec2(px), 0);
  if (u_clip == 1 && hist.a > 0.0) {
    // 邻域约束：历史颜色不允许超出当前 3×3 邻域的范围
    vec3 mn = vec3(1e9), mx = vec3(-1e9);
    ivec2 c = ivec2(floor(q + 0.5));
    for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
      vec4 s = diskAt(c + ivec2(i, j));
      vec3 v = comp(s.rgb + s.a * sky);
      mn = min(mn, v); mx = max(mx, v);
    }
    vec3 pad = 0.10 * (mx - mn) + 0.002;
    hist.rgb = clamp(hist.rgb, mn - pad, mx + pad);
  }
  float w = beta + 0.03;
  // 阴影边缘与光子环的几何不随盘转动，可以多累积几帧，细线才连续
  float W = min(hist.a, u_maxW * (hole > 0.02 && hole < 0.98 && u_maxW > 4.0 ? 4.0 : 1.0));
  fragColor = vec4(mix(hist.rgb, cur, w / (W + w)), W + w);
}
