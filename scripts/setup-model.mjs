import { mkdir, copyFile, rename, stat } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
const dir = new URL('../public/mediapipe/', import.meta.url);
await mkdir(new URL('wasm/', dir), { recursive: true });
for (const file of ['vision_wasm_internal.js', 'vision_wasm_internal.wasm', 'vision_wasm_nosimd_internal.js', 'vision_wasm_nosimd_internal.wasm']) {
  await copyFile(new URL(`../node_modules/@mediapipe/tasks-vision/wasm/${file}`, import.meta.url), new URL(`wasm/${file}`, dir));
}
// 模型已存在时跳过（脚本可重复执行）。
async function download(url, file) {
  const target = new URL(file, dir), partial = new URL(`${file}.part`, dir);
  try {
    const info = await stat(target);
    if (info.size > 1024) { console.log(`已存在，跳过 ${file}`); return; }
  } catch { /* 不存在则下载 */ }
  const response = await fetch(url);
  if (!response.ok || !response.body) throw new Error(`模型下载失败: ${response.status}`);
  // 先下到 .part，按 Content-Length 校验完整后再改名：下载中断留下的半截文件
  // 不会被下一次的“已存在，跳过”当成完整模型（旧逻辑直接写最终文件名，中断后永远修不好）。
  const expected = Number(response.headers.get('content-length')) || 0;
  await pipeline(Readable.fromWeb(response.body), createWriteStream(partial));
  const size = (await stat(partial)).size;
  if (expected && size !== expected) throw new Error(`模型下载不完整（${size} / ${expected} 字节）：${file}。请重新运行 npm run setup:model。`);
  await rename(partial, target);
  console.log(`已下载 ${file}`);
}
await download('https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task', 'hand_landmarker.task');
await download('https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task', 'pose_landmarker_full.task');
console.log('手势/姿态模型与 WASM 已保存到 public/mediapipe。后续使用无需外部模型请求。');
