// 整数哈希与梯度噪声
uvec3 pcg3d(uvec3 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return v;
}
vec3 hash3(ivec3 p) { return vec3(pcg3d(uvec3(p + 32768))) * (1.0 / 4294967295.0); }

// 二维梯度噪声，x 方向以整数 period 为周期（用于 φ 方向，天然没有接缝），输出约 [-1, 1]
float pnoise(vec2 p, int period, int seed) {
  vec2 ip = floor(p), f = p - ip;
  ivec2 i = ivec2(ip);
  int x0 = ((i.x % period) + period) % period, x1 = (x0 + 1) % period;
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  vec2 g00 = hash3(ivec3(x0, i.y, seed)).xy * 2.0 - 1.0;
  vec2 g10 = hash3(ivec3(x1, i.y, seed)).xy * 2.0 - 1.0;
  vec2 g01 = hash3(ivec3(x0, i.y + 1, seed)).xy * 2.0 - 1.0;
  vec2 g11 = hash3(ivec3(x1, i.y + 1, seed)).xy * 2.0 - 1.0;
  float a = mix(dot(g00, f), dot(g10, f - vec2(1, 0)), u.x);
  float b = mix(dot(g01, f - vec2(0, 1)), dot(g11, f - vec2(1, 1)), u.x);
  return 1.7 * mix(a, b, u.y);
}

float gnoise(vec3 p) {
  vec3 ip = floor(p), f = p - ip;
  ivec3 i = ivec3(ip);
  vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float n[8];
  for (int k = 0; k < 8; k++) {
    ivec3 o = ivec3(k & 1, (k >> 1) & 1, (k >> 2) & 1);
    n[k] = dot(hash3(i + o) * 2.0 - 1.0, f - vec3(o));
  }
  return 1.6 * mix(mix(mix(n[0], n[1], u.x), mix(n[2], n[3], u.x), u.y),
                   mix(mix(n[4], n[5], u.x), mix(n[6], n[7], u.x), u.y), u.z);
}
float fbm(vec3 p, int oct) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < oct; i++) { s += a * gnoise(p); p = p * 2.03 + vec3(1.7, 9.2, 3.1); a *= 0.5; }
  return s;
}
float ridged(vec3 p, int oct) {
  float s = 0.0, a = 0.5, w = 1.0;
  for (int i = 0; i < oct; i++) {
    float n = 1.0 - abs(gnoise(p));
    n *= n * w; w = clamp(n * 1.6, 0.0, 1.0);
    s += a * n; p = p * 2.07 + vec3(5.1, 1.3, 7.7); a *= 0.5;
  }
  return s;
}
