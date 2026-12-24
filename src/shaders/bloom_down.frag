// 泛光降采样：13 次采样的下采样滤波（Jimenez 2014）。
// 第一级使用 Karis 平均，压制单个极亮像素造成的闪烁。
uniform sampler2D u_src;
uniform vec2 u_srcTexel;
uniform int u_karis;
in vec2 v_uv;
out vec4 fragColor;

uniform int u_packed;   // 第一级的输入是压缩过的 HDR
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
vec3 kw(vec3 c) { return c / (1.0 + luma(c)); }

vec3 fetch(vec2 uv) {
  vec3 c = texture(u_src, uv).rgb;
  return u_packed == 1 ? c / max(1.0 - luma(c), 1e-3) : c;
}

void main() {
  vec2 t = u_srcTexel;
  vec3 a = fetch(v_uv + t * vec2(-2, 2));
  vec3 b = fetch(v_uv + t * vec2( 0, 2));
  vec3 c = fetch(v_uv + t * vec2( 2, 2));
  vec3 d = fetch(v_uv + t * vec2(-2, 0));
  vec3 e = fetch(v_uv);
  vec3 f = fetch(v_uv + t * vec2( 2, 0));
  vec3 g = fetch(v_uv + t * vec2(-2,-2));
  vec3 h = fetch(v_uv + t * vec2( 0,-2));
  vec3 i = fetch(v_uv + t * vec2( 2,-2));
  vec3 j = fetch(v_uv + t * vec2(-1, 1));
  vec3 k = fetch(v_uv + t * vec2( 1, 1));
  vec3 l = fetch(v_uv + t * vec2(-1,-1));
  vec3 m = fetch(v_uv + t * vec2( 1,-1));
  vec3 o;
  if (u_karis == 1) {
    vec3 g0 = (a + b + d + e) * 0.25, g1 = (b + c + e + f) * 0.25;
    vec3 g2 = (d + e + g + h) * 0.25, g3 = (e + f + h + i) * 0.25;
    vec3 g4 = (j + k + l + m) * 0.25;
    vec3 s = kw(g0) * 0.125 + kw(g1) * 0.125 + kw(g2) * 0.125 + kw(g3) * 0.125 + kw(g4) * 0.5;
    o = s / max(1.0 - luma(s), 1e-4);   // 反变换回线性 HDR
  } else {
    o = e * 0.125 + (a + c + g + i) * 0.03125 + (b + d + f + h) * 0.0625 + (j + k + l + m) * 0.125;
  }
  fragColor = vec4(max(o, 0.0), 1.0);
}
