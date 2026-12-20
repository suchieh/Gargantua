#version 300 es
// 全屏三角形：不需要顶点缓冲，用 gl_VertexID 生成 3 个顶点覆盖整个视口
out vec2 v_uv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  v_uv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
