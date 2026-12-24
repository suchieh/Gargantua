// 盘中气体的运动学（trace.frag 与 bake_disk.frag 共用）
uniform float u_a;          // 自旋
uniform float u_rp;         // 外视界
uniform float u_isco;       // 最内稳定圆轨道
uniform vec2  u_plungeEL;   // ISCO 圆轨道的 E、L：以内的气体带着它们坠落

// ISCO 以内坠落气体的四维速度 (u^t, u^r, u^φ)，Kerr–Schild 坐标，写成视界处不发散的形式
vec3 plungeU(float r) {
  float a = u_a, E = u_plungeEL.x, L = u_plungeEL.y;
  float r2 = r * r, D = r2 - 2.0 * r + a * a;
  float P = E * (r2 + a * a) - a * L;
  float K = r2 + (L - a * E) * (L - a * E);
  float sq = sqrt(max(P * P - D * K, 0.0));
  float k = K / (P + sq);
  return vec3(-a * (a * E - L) + P + 2.0 * r * k, -sq, -(a * E - L) + a * k) / r2;
}
// 坐标角速度 Ω = dφ/dt
float gasOmega(float r) {
  if (r >= u_isco) return 1.0 / (r * sqrt(r) + u_a);
  vec3 u = plungeU(r);
  return u.z / u.x;
}
