// 逐帧渲染演示视频：node tools/film.mjs spin|fall 输出.mp4 [起始秒] [结束秒] [帧率] [采样数] [宽] [JSON]
// 需要系统里有 ffmpeg。画面逐帧离线渲染，与实时画面用的是同一套着色器。
import { spawn } from 'node:child_process';
import { open } from './browser.mjs';
const [mode, out, t0 = '0', t1 = '29', fps = '30', samples = '8', width = '1920', extra = '{}'] = process.argv.slice(2);
const w = +width, h = Math.round((w * 9) / 16), o = JSON.parse(extra);
const b = await open({ width: 640, height: 360 });
const enc = out.endsWith('.mp4')
  ? ['-c:v', 'libx264', '-crf', '21', '-preset', 'slow', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out]
  : ['-q:v', '2', out];
const ff = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', fps, '-i', '-', ...enc], { stdio: ['pipe', 'inherit', 'inherit'] });
const n = Math.round((t1 - t0) * fps), start = Date.now();
for (let i = 0; i < n; i++) {
  const s = +t0 + i / fps;
  const j = await b.page.evaluate((a) => window.__g.film(a), { w, h, samples: +samples, ...o, ...(mode === 'fall' ? { fall: { s, look: o.look } } : { time: 330 + s * 5 }) });
  if (!ff.stdin.write(Buffer.from(j, 'base64'))) await new Promise((r) => ff.stdin.once('drain', r));
  if (i % 100 === 99) console.log(`${i + 1}/${n}，${((Date.now() - start) / (i + 1)).toFixed(0)} ms/帧`);
}
ff.stdin.end();
await new Promise((r) => ff.on('close', r));
await b.close();
console.log('完成', out);
