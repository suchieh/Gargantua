// 轨道相机：以黑洞为中心，用（倾角、方位角、距离）描述观察者位置
// 吸积盘位于 y = 0 平面，盘法线为 +y。
// 倾角 0° = 从正上方俯视（盘正面），90° = 侧视（盘侧面），180° = 从正下方仰视。

const DEG = Math.PI / 180;

export function orbitCamera(inclDeg, azimDeg, dist, rollDeg = 0) {
  const i = Math.min(Math.max(inclDeg, 0), 180) * DEG;
  const a = azimDeg * DEG;
  const n = [Math.sin(i) * Math.cos(a), Math.cos(i), Math.sin(i) * Math.sin(a)];
  const pos = n.map((v) => v * dist);
  const fwd = n.map((v) => -v);
  // “上”方向取位置对倾角的负导数，对所有倾角（包括 0° 与 180°）都连续
  let up = [-Math.cos(i) * Math.cos(a), Math.sin(i), -Math.cos(i) * Math.sin(a)];
  let right = cross(fwd, up);
  if (rollDeg) {
    const r = rollDeg * DEG, c = Math.cos(r), s = Math.sin(r);
    const nr = right.map((v, k) => c * v + s * up[k]);
    const nu = up.map((v, k) => c * v - s * right[k]);
    right = nr; up = nu;
  }
  return { pos, fwd, up: normalize(up), right: normalize(right) };
}

function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function normalize(v) {
  const l = Math.hypot(v[0], v[1], v[2]);
  return v.map((x) => x / l);
}
