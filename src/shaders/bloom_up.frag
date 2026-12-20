#version 300 es
// 泛光升采样：3x3 帐篷滤波，结果以加法混合叠加到上一级
precision highp float;
uniform sampler2D u_src;
uniform vec2 u_srcTexel;
uniform float u_radius;
in vec2 v_uv;
out vec4 fragColor;
void main() {
  vec2 t = u_srcTexel * u_radius;
  vec3 s = texture(u_src, v_uv).rgb * 4.0;
  s += (texture(u_src, v_uv + vec2(-t.x, 0)).rgb + texture(u_src, v_uv + vec2(t.x, 0)).rgb
      + texture(u_src, v_uv + vec2(0, -t.y)).rgb + texture(u_src, v_uv + vec2(0, t.y)).rgb) * 2.0;
  s += texture(u_src, v_uv + vec2(-t.x, -t.y)).rgb + texture(u_src, v_uv + vec2(t.x, -t.y)).rgb
     + texture(u_src, v_uv + vec2(-t.x, t.y)).rgb + texture(u_src, v_uv + vec2(t.x, t.y)).rgb;
  fragColor = vec4(s / 16.0, 1.0);
}
