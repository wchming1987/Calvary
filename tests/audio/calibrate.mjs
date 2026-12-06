#!/usr/bin/env node
/*
 * 开发期一次性校准脚本（不参与运行时、不被前端引用）：
 * 以 ffmpeg loudnorm 的 BS.1770 积分响度 input_i 为参照，与本项目基于 RMS 的
 * 估算 linearToDb(computeRms(monoPcm)) 对比；delta = 参照LUFS - 项目RMS(dBFS)，
 * 样本均值即建议写入 loudness-math.js 的 CALIB_OFFSET。
 * 仅开发机需要 ffmpeg；标定样本放入 .calib-tmp/（已 gitignore，不入库）。
 */
import { spawnSync } from "node:child_process";
import { computeRms, linearToDb } from "../../static/audio/loudness-math.js";

function referenceLufs(file) {
  // loudnorm 分析结果以 JSON 打印到 stderr，stdout 为 null 输出
  const r = spawnSync(
    "ffmpeg",
    ["-i", file, "-af", "loudnorm=I=-14:print_format=json", "-f", "null", "-"],
    { encoding: "utf8", maxBuffer: 1 << 30 }
  );
  if (r.status !== 0) throw new Error(r.stderr || `ffmpeg 分析失败：${file}`);
  // ffmpeg 9.0.2 在 loudnorm JSON 之后仍会向 stderr 追加 muxer 汇总行，
  // 故截取最后一个 "{" 到与之配对的第一个 "}"，避免尾部非 JSON 文本使 JSON.parse 失败
  const start = r.stderr.lastIndexOf("{");
  const jsonText = r.stderr.slice(start, r.stderr.indexOf("}", start) + 1);
  return Number(JSON.parse(jsonText).input_i);
}

function projectRmsDbfs(file) {
  // 解码为单声道 32-bit float 小端 PCM，从 stdout 取二进制
  const r = spawnSync(
    "ffmpeg",
    ["-i", file, "-ac", "1", "-ar", "44100", "-f", "f32le", "-"],
    { maxBuffer: 1 << 30 }
  );
  if (r.status !== 0) throw new Error(`ffmpeg 解码失败：${file}`);
  const bytes = r.stdout.byteOffset % 4 === 0 ? r.stdout : Buffer.from(r.stdout);
  const pcm = new Float32Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.length / 4));
  return linearToDb(computeRms(pcm));
}

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error("用法: node tests/audio/calibrate.mjs <sample1.mp3> [sample2.mp3 ...]");
  process.exit(1);
}

const deltas = files.map((file) => {
  const ref = referenceLufs(file);
  const rmsDb = projectRmsDbfs(file);
  const delta = ref - rmsDb;
  console.log(`${file}\tffmpeg=${ref.toFixed(2)} LUFS\trms=${rmsDb.toFixed(2)} dBFS\tdelta=${delta.toFixed(2)}`);
  return delta;
});

const mean = deltas.reduce((a, b) => a + b, 0) / deltas.length;
console.log(
  `\n建议 CALIB_OFFSET = ${mean.toFixed(2)}（样本数 ${deltas.length}，极差 ${(Math.max(...deltas) - Math.min(...deltas)).toFixed(2)} LU）`
);
