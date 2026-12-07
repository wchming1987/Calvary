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

// 从 ffmpeg stderr 中取最后一个「花括号配平」的 JSON 对象；
// ffmpeg 9 在 loudnorm JSON 之后还会追加 muxer 汇总行，需剥离尾部非 JSON 文本
function extractLastJsonObject(text) {
  const start = text.lastIndexOf("{");
  if (start < 0) throw new Error("ffmpeg 输出中未找到 loudnorm JSON");
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) return text.slice(start, i + 1);
  }
  throw new Error("loudnorm JSON 花括号未闭合，无法解析");
}

function referenceLufs(file) {
  // loudnorm 分析结果以 JSON 打印到 stderr，stdout 为 null 输出
  const r = spawnSync(
    "ffmpeg",
    ["-i", file, "-af", "loudnorm=I=-14:print_format=json", "-f", "null", "-"],
    { encoding: "utf8", maxBuffer: 1 << 30 }
  );
  // r.error 覆盖 ffmpeg 不存在（ENOENT）等进程无法启动的情况，此时 status 为 null
  if (r.error) throw new Error(`无法调用 ffmpeg（${r.error.message}），请确认已安装并在 PATH 中`);
  if (r.status !== 0) throw new Error(r.stderr || `ffmpeg 分析失败：${file}`);
  const inputI = Number(JSON.parse(extractLastJsonObject(r.stderr)).input_i);
  // 静音等素材 loudnorm 会返回 input_i=-inf，会污染均值，须显式拦截
  if (!Number.isFinite(inputI)) {
    throw new Error(`${file} 的参照响度非有限值（input_i=-inf，多为静音素材），不能用于标定`);
  }
  return inputI;
}

function projectRmsDbfs(file) {
  // 解码为单声道 32-bit float 小端 PCM，从 stdout 取二进制
  const r = spawnSync(
    "ffmpeg",
    ["-i", file, "-ac", "1", "-ar", "44100", "-f", "f32le", "-"],
    { maxBuffer: 1 << 30 }
  );
  if (r.error) throw new Error(`无法调用 ffmpeg（${r.error.message}），请确认已安装并在 PATH 中`);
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
