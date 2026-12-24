// 微细节：一张双向无缝的细丝纹理。trace.frag 把它贴在每个时间切片的共动坐标里，
// 只存活一个切片间隔就淡出，所以会被剪切、但不会越缠越密。
in vec2 v_uv;
out vec4 fragColor;
float tnoise(vec2 p, ivec2 per, int seed) {
  vec2 ip = floor(p), f = p - ip;
  ivec2 a = ivec2(ip) % per, b = (a + 1) % per;
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  vec2 g00 = hash3(ivec3(a.x, a.y, seed)).xy * 2.0 - 1.0, g10 = hash3(ivec3(b.x, a.y, seed)).xy * 2.0 - 1.0;
  vec2 g01 = hash3(ivec3(a.x, b.y, seed)).xy * 2.0 - 1.0, g11 = hash3(ivec3(b.x, b.y, seed)).xy * 2.0 - 1.0;
  return 1.7 * mix(mix(dot(g00, f), dot(g10, f - vec2(1, 0)), u.x), mix(dot(g01, f - vec2(0, 1)), dot(g11, f - vec2(1, 1)), u.x), u.y);
}
void main() {
  vec2 q = v_uv;
  vec2 w = vec2(tnoise(q * vec2(5, 4), ivec2(5, 4), 1), tnoise(q * vec2(5, 4), ivec2(5, 4), 2));
  vec2 w2 = vec2(tnoise(q * vec2(17, 13), ivec2(17, 13), 3), tnoise(q * vec2(17, 13), ivec2(17, 13), 4));
  q = fract(q + w * vec2(0.05, 0.10) + w2 * vec2(0.012, 0.028));
  float s = 0.0, a = 0.5;
  ivec2 per = ivec2(5, 7);
  for (int i = 0; i < 5; i++) {
    float n = 1.0 - abs(tnoise(q * vec2(per), per, 10 + i));
    s += a * (n * n * n - 0.38);
    s += 0.35 * a * tnoise(q * vec2(per) , per, 30 + i);
    per *= 2; a *= 0.66;
  }
  fragColor = vec4(clamp(0.5 + 0.62 * s, 0.0, 1.0), 0.0, 0.0, 1.0);
}
