#version 300 es
// 合成：HDR 场景 + 泛光 → 曝光 → AgX 色调映射 → 暗角 → 抖动
precision highp float;
uniform sampler2D u_scene;
uniform sampler2D u_bloom;
uniform float u_bloomStrength;
uniform float u_exposure;
uniform vec2 u_resolution;
uniform int u_useBloom;
in vec2 v_uv;
out vec4 fragColor;

// ---- AgX（Troy Sobotka 的显示变换，这里是常用的多项式拟合版本）----
const mat3 AGX_IN = mat3(
  0.842479062253094, 0.0423282422610123, 0.0423756549057051,
  0.0784335999999992, 0.878468636469772, 0.0784336,
  0.0792237451477643, 0.0791661274605434, 0.879142973793104);
const mat3 AGX_OUT = mat3(
  1.19687900512017, -0.0528968517574562, -0.0529716355144438,
  -0.0980208811401368, 1.15190312990417, -0.0980434501171241,
  -0.0990297440797205, -0.0989611768448433, 1.15107367264116);

vec3 agxContrast(vec3 x) {
  vec3 x2 = x * x;
  vec3 x4 = x2 * x2;
  return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
}

vec3 agx(vec3 c) {
  const float minEv = -12.47393;
  const float maxEv = 4.026069;
  c = AGX_IN * c;
  c = clamp(log2(max(c, 1e-10)), minEv, maxEv);
  c = (c - minEv) / (maxEv - minEv);
  c = agxContrast(c);
  // “punchy” 观感：略增饱和度，让橙色更浓
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = l + 1.3 * (c - l);
  c = AGX_OUT * c;
  return clamp(c, 0.0, 1.0);   // 结果已是近似 gamma 2.2 编码的显示值
}

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

void main() {
  vec3 hdr = texture(u_scene, v_uv).rgb;
  if (u_useBloom == 1) {
    hdr += texture(u_bloom, v_uv).rgb * u_bloomStrength;
  }
  hdr *= u_exposure;
  vec3 c = agx(hdr);
  // 轻微暗角
  vec2 q = v_uv - 0.5;
  q.x *= u_resolution.x / u_resolution.y;
  c *= mix(1.0, 0.82, smoothstep(0.35, 1.05, length(q)));
  // 抖动，避免 8 位输出的色带
  c += (hash12(gl_FragCoord.xy) - 0.5) / 255.0;
  fragColor = vec4(c, 1.0);
}
