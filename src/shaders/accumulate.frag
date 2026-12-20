#version 300 es
// 时间累积抗锯齿：每帧对像素做亚像素抖动，并与历史帧按权重混合。
// 视角/参数不变时权重 = 1/(n+1)，画面逐渐收敛为多重采样结果；
// 动画进行中权重有下限，相当于很短的运动模糊，换来稳定无闪烁的细节（如光子环）。
precision highp float;
uniform sampler2D u_cur;
uniform sampler2D u_hist;
uniform float u_weight;
in vec2 v_uv;
out vec4 fragColor;
void main() {
  vec3 c = texture(u_cur, v_uv).rgb;
  vec3 h = texture(u_hist, v_uv).rgb;
  fragColor = vec4(mix(h, c, u_weight), 1.0);
}
