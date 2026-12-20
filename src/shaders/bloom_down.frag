#version 300 es
// 泛光降采样：13 次采样的下采样滤波（Jimenez 2014）。
// 第一级使用 Karis 平均，压制单个极亮像素造成的闪烁。
precision highp float;
uniform sampler2D u_src;
uniform vec2 u_srcTexel;
uniform int u_karis;
in vec2 v_uv;
out vec4 fragColor;

float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
vec3 kw(vec3 c) { return c / (1.0 + luma(c)); }

void main() {
  vec2 t = u_srcTexel;
  vec3 a = texture(u_src, v_uv + t * vec2(-2, 2)).rgb;
  vec3 b = texture(u_src, v_uv + t * vec2( 0, 2)).rgb;
  vec3 c = texture(u_src, v_uv + t * vec2( 2, 2)).rgb;
  vec3 d = texture(u_src, v_uv + t * vec2(-2, 0)).rgb;
  vec3 e = texture(u_src, v_uv).rgb;
  vec3 f = texture(u_src, v_uv + t * vec2( 2, 0)).rgb;
  vec3 g = texture(u_src, v_uv + t * vec2(-2,-2)).rgb;
  vec3 h = texture(u_src, v_uv + t * vec2( 0,-2)).rgb;
  vec3 i = texture(u_src, v_uv + t * vec2( 2,-2)).rgb;
  vec3 j = texture(u_src, v_uv + t * vec2(-1, 1)).rgb;
  vec3 k = texture(u_src, v_uv + t * vec2( 1, 1)).rgb;
  vec3 l = texture(u_src, v_uv + t * vec2(-1,-1)).rgb;
  vec3 m = texture(u_src, v_uv + t * vec2( 1,-1)).rgb;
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
