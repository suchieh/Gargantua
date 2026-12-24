// 合成：HDR 场景 + 泛光 → 曝光 → 色调映射 → 暗角 → 抖动
uniform sampler2D u_scene;    // 压缩过的线性 HDR：c/(1+Y)
uniform sampler2D u_bloom;
uniform sampler2D u_dir;      // w = 阴影比例
uniform vec2 u_dirScale;      // 输出 uv → 内部目标 uv
uniform float u_bloomStrength;
uniform float u_exposure;
uniform float u_fade;
uniform vec2 u_resolution;
in vec2 v_uv;
out vec4 fragColor;

float lum(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

// 色调曲线：暗部留一点趾部让缝隙沉下去，高光平缓地滚到白
vec3 curve(vec3 x) {
  x = max(x, 0.0);
  return (x * (2.35 * x + 0.055)) / (x * (2.30 * x + 0.62) + 0.115);
}
vec3 tonemap(vec3 c) {
  // 逐通道曲线会让高光褪向白色，保亮度曲线会保住颜色；两者折中
  vec3 a = curve(c);
  float l = lum(c);
  vec3 b = c * (curve(vec3(l)).x / max(l, 1e-6));
  float over = max(max(b.r, b.g), b.b);
  b = mix(b, vec3(lum(b)), smoothstep(0.75, 1.9, over));
  return clamp(mix(a, b, 0.42), 0.0, 1.0);
}
vec3 toSRGB(vec3 c) { return mix(12.92 * c, 1.055 * pow(max(c, 1e-6), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

void main() {
  vec3 c = texture(u_scene, v_uv).rgb;
  c = c / max(1.0 - lum(c), 1e-3);
  // 阴影必须是干净的黑：泛光模拟镜头散射，但不允许漫进阴影内部
  vec2 t = 1.5 / vec2(textureSize(u_dir, 0));
  vec2 duv = v_uv * u_dirScale;
  float hole = 0.25 * (texture(u_dir, duv + t * vec2(1, 1)).w + texture(u_dir, duv + t * vec2(-1, 1)).w
                     + texture(u_dir, duv + t * vec2(1, -1)).w + texture(u_dir, duv + t * vec2(-1, -1)).w);
  c += texture(u_bloom, v_uv).rgb * u_bloomStrength * (1.0 - 0.985 * smoothstep(0.0, 1.0, hole));
  c *= u_exposure;
  vec2 q = v_uv - 0.5;
  q.x *= u_resolution.x / u_resolution.y;
  c *= mix(1.0, 0.62, smoothstep(0.35, 1.15, length(q)));
  c = toSRGB(tonemap(c)) * u_fade;
  c += (hash12(gl_FragCoord.xy) - 0.5) / 255.0;
  fragColor = vec4(c, 1.0);
}
