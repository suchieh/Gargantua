// 黑体辐射颜色查找表
// 对普朗克谱乘以 CIE 1931 颜色匹配函数（Wyman–Sloan–Shirley 2013 多瓣高斯拟合）积分，
// 得到 XYZ，再转成线性 sRGB。
//   RGB 通道：色度（亮度 Y 归一化为 1）
//   A 通道：该温度黑体的视觉亮度 Y(T)，相对于 6500K 黑体
// 黑体光谱经过红移因子 g 之后仍是黑体（温度变为 gT），所以观测亮度就是 Y(gT)，这是精确的。

export const BB_TMIN = 1000;
export const BB_TMAX = 40000;

function lobe(l, mu, s1, s2) {
  const t = (l - mu) / (l < mu ? s1 : s2);
  return Math.exp(-0.5 * t * t);
}
function cieX(l) {
  return 1.056 * lobe(l, 599.8, 37.9, 31.0) + 0.362 * lobe(l, 442.0, 16.0, 26.7) - 0.065 * lobe(l, 501.1, 20.4, 26.2);
}
function cieY(l) {
  return 0.821 * lobe(l, 568.8, 46.9, 40.5) + 0.286 * lobe(l, 530.9, 16.3, 31.1);
}
function cieZ(l) {
  return 1.217 * lobe(l, 437.0, 11.8, 36.0) + 0.681 * lobe(l, 459.0, 26.0, 13.8);
}

function planck(lambdaNm, T) {
  const l = lambdaNm * 1e-9;
  const h = 6.62607015e-34, c = 2.99792458e8, k = 1.380649e-23;
  return (2 * h * c * c) / (l ** 5) / (Math.exp((h * c) / (l * k * T)) - 1);
}

function integrate(T) {
  let X = 0, Y = 0, Z = 0;
  for (let l = 380; l <= 780; l += 2) {
    const p = planck(l, T);
    X += p * cieX(l);
    Y += p * cieY(l);
    Z += p * cieZ(l);
  }
  return [X, Y, Z];
}

export function blackbodyLuminance(T) {
  return integrate(T)[1];
}

export function blackbodyRGB(T) {
  let [X, Y, Z] = integrate(T);
  X /= Y; Z /= Y; Y = 1;
  let r = 3.2406 * X - 1.5372 * Y - 0.4986 * Z;
  let g = -0.9689 * X + 1.8758 * Y + 0.0415 * Z;
  let b = 0.0557 * X - 0.2040 * Y + 1.0570 * Z;
  r = Math.max(r, 0); g = Math.max(g, 0); b = Math.max(b, 0);
  // 裁掉负值后重新把亮度归一化
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return [r / lum, g / lum, b / lum];
}

export function buildBlackbodyLUT(size = 256) {
  const data = new Float32Array(size * 4);
  const yRef = blackbodyLuminance(6500);
  for (let i = 0; i < size; i++) {
    const u = i / (size - 1);
    const T = BB_TMIN * Math.pow(BB_TMAX / BB_TMIN, u);
    const [r, g, b] = blackbodyRGB(T);
    data[i * 4] = r; data[i * 4 + 1] = g; data[i * 4 + 2] = b;
    data[i * 4 + 3] = blackbodyLuminance(T) / yRef;
  }
  return data;
}
