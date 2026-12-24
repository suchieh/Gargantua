// 背景天空烘焙到立方体贴图：深靛蓝底色、银河与尘埃带、暗星、几处远星系。
// 只在启动时画一次，所以可以用很多层噪声；亮星不在这里，见 resolve.frag。
uniform int u_face;
uniform vec3 u_galN;        // 银河面法线
uniform vec3 u_galC;        // 银心方向
uniform vec3 u_gx[5];       // 远星系方向
uniform sampler2D u_bbLUT;
in vec2 v_uv;
out vec4 fragColor;

vec3 faceDir(int f, vec2 q) {
  if (f == 0) return normalize(vec3(1.0, -q.y, -q.x));
  if (f == 1) return normalize(vec3(-1.0, -q.y, q.x));
  if (f == 2) return normalize(vec3(q.x, 1.0, q.y));
  if (f == 3) return normalize(vec3(q.x, -1.0, -q.y));
  if (f == 4) return normalize(vec3(q.x, -q.y, 1.0));
  return normalize(vec3(-q.x, -q.y, -1.0));
}
vec3 bb(float T) { return textureLod(u_bbLUT, vec2(clamp(log(T / 1000.0) / log(40.0), 0.0, 1.0), 0.5), 0.0).rgb; }

// 三维格子里的星：每格至多一颗，投影到球面，天然没有面与面之间的接缝
vec3 stars(vec3 d, float N, float prob, float sig, int seed) {
  vec3 p = d * N, ip = floor(p);
  vec3 c = vec3(0.0);
  for (int k = 0; k < 27; k++) {
    ivec3 o = ivec3(k % 3, (k / 3) % 3, k / 9) - 1;
    ivec3 cell = ivec3(ip) + o;
    vec3 h = hash3(cell + seed * 257);
    if (h.x > prob) continue;
    vec3 h2 = hash3(cell.zxy + seed * 131 + 77);
    vec3 s = vec3(cell) + h2;
    float R = length(s);
    if (abs(R - N) > 0.5) continue;                       // 只留球壳附近的，避免一颗星被数两次
    float th2 = dot(d - s / R, d - s / R);
    float L = pow(h.y, 9.0) * 8.0 + 0.10;
    c += bb(mix(3200.0, 12000.0, h.z * h.z)) * L * exp(-0.5 * th2 / (sig * sig));
  }
  return c;
}

vec3 galaxy(vec3 d, vec3 g, vec3 up, float size, float tilt, float seed, vec3 warm, vec3 cool) {
  float cz = dot(d, g);
  if (cz < 0.9) return vec3(0.0);
  vec3 gx = normalize(cross(up, g)), gy = cross(g, gx);
  vec2 q = vec2(dot(d, gx), dot(d, gy)) / (cz * size);
  vec2 e = vec2(q.x, q.y * tilt);
  float r = length(e);
  if (r > 6.0) return vec3(0.0);
  float ang = atan(e.y, e.x);
  float arm = 0.5 + 0.5 * cos(2.0 * ang - 5.0 * log(r + 0.08) + seed);
  float n = fbm(vec3(e * 2.4, seed), 5);
  float disc = exp(-r * 1.15) * (0.25 + 1.2 * arm * arm) * clamp(0.9 + 1.4 * n, 0.0, 2.0);
  float dust = smoothstep(0.1, 0.5, ridged(vec3(e * 1.7, seed + 3.0), 3) * arm);
  float core = exp(-r * r * 18.0) * 2.4 + exp(-r * 4.5) * 0.8;
  return cool * disc * (1.0 - 0.55 * dust) + warm * core;
}

void main() {
  vec3 d = faceDir(u_face, v_uv * 2.0 - 1.0);
  float b = dot(d, u_galN);                               // sin(银纬)
  float lon = dot(d, u_galC);
  float bulge = smoothstep(-0.2, 1.0, lon);

  // 低频起伏让银河边缘参差不齐
  vec3 wq = d * 2.3;
  vec3 wv = vec3(fbm(wq, 4), fbm(wq + 13.7, 4), fbm(wq + 29.1, 4));
  float bb1 = b + 0.10 * wv.x;
  float width = mix(0.10, 0.20, bulge * bulge);
  float band = exp(-bb1 * bb1 / (2.0 * width * width));
  float wide = exp(-b * b / 0.16);
  float cloud = clamp(0.50 + 1.7 * fbm(d * 6.0 + wv * 1.4, 7), 0.0, 2.2);
  cloud *= cloud;

  // 尘埃带：贴着银道面的暗丝，向两侧伸出枝杈
  float dn = ridged(d * vec3(3.4) + wv * 1.1 + 4.0, 6);
  float dn2 = fbm(d * 11.0 + wv * 2.0 + 9.0, 6);
  float lane = exp(-pow((bb1 + 0.018) / (width * 0.55), 2.0));
  float dust = clamp(smoothstep(0.30, 0.78, dn + 0.35 * dn2) * (0.35 + 0.95 * lane), 0.0, 1.0) * smoothstep(0.02, 0.35, band);
  float trans = exp(-3.4 * dust);

  vec3 col = vec3(0.0011, 0.0018, 0.0048);                                      // 深靛蓝底
  col += vec3(0.0010, 0.0021, 0.0062) * clamp(0.5 + 1.6 * fbm(d * 1.6 + 5.0, 5), 0.0, 1.6);   // 大片淡蓝起伏
  vec3 star = mix(vec3(0.30, 0.47, 1.0), vec3(1.0, 0.78, 0.55), 0.06 + 0.62 * bulge * bulge * bulge);
  col += star * band * cloud * mix(0.046, 0.105, bulge * bulge * bulge) * trans;
  col += vec3(0.30, 0.40, 0.85) * wide * 0.006 * (0.6 + 0.6 * wv.y);
  // 零星的电离氢区，非常克制
  float h2 = smoothstep(0.42, 0.75, fbm(d * 8.0 + 31.0, 5) + 0.25 * band) * band;
  col += vec3(0.85, 0.22, 0.32) * h2 * 0.012 * trans;

  // 暗星：密度跟着银河走
  float dm = (0.35 + 1.4 * band * cloud) * mix(1.0, trans, 0.85);
  col += stars(d, 330.0, clamp(0.10 * dm, 0.0, 0.5), 0.00046, 1) * 0.16;
  col += stars(d, 150.0, clamp(0.09 * dm, 0.0, 0.5), 0.00048, 2) * 0.42;
  col += stars(d, 61.0, 0.07 * (0.6 + 0.5 * band), 0.00052, 3) * 1.2;

  col += galaxy(d, u_gx[0], vec3(0.2, 0.1, 1.0), 0.030, 1.9, 0.3, vec3(1.0, 0.78, 0.52), vec3(0.42, 0.56, 1.0)) * 0.75;
  col += galaxy(d, u_gx[1], vec3(0.7, 0.2, 0.6), 0.012, 3.2, 2.1, vec3(1.0, 0.74, 0.50), vec3(0.50, 0.60, 1.0)) * 0.55;
  col += galaxy(d, u_gx[2], vec3(-0.5, 0.6, 0.3), 0.010, 1.3, 4.4, vec3(1.0, 0.80, 0.60), vec3(0.45, 0.62, 1.0)) * 0.55;
  col += galaxy(d, u_gx[3], vec3(0.1, 0.9, 0.3), 0.016, 2.6, 5.2, vec3(1.0, 0.70, 0.46), vec3(0.60, 0.62, 0.95)) * 0.50;
  col += galaxy(d, u_gx[4], vec3(0.9, -0.2, 0.4), 0.008, 1.6, 1.2, vec3(1.0, 0.76, 0.55), vec3(0.45, 0.58, 1.0)) * 0.60;
  fragColor = vec4(max(col, 0.0), 1.0);
}
