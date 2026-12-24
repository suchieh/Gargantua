// 只给纹理数组的一层生成缩小级别（generateMipmap 会把所有层重做一遍，造成卡顿）
uniform sampler2DArray u_src;   // 基准级别已设为上一级
uniform float u_layer;
in vec2 v_uv;
out vec4 fragColor;
void main() { fragColor = textureLod(u_src, vec3(v_uv, u_layer), 0.0); }
