import { test } from "node:test";
import assert from "node:assert/strict";
import {
  TARGET_LUFS, PEAK_LIMIT, CALIB_OFFSET, MANUAL_GAIN_MIN_DB, MANUAL_GAIN_MAX_DB,
  linearToDb, dbToLinear, computeRms, computePeak, downmixToMono,
  estimateLufs, applyGain, clampGainForPeak,
} from "../../static/audio/loudness-math.js";

test("dB 与线性值互逆", () => {
  assert.equal(dbToLinear(0), 1);
  assert.ok(Math.abs(linearToDb(dbToLinear(6)) - 6) < 1e-9);
  assert.equal(linearToDb(0), -Infinity);
});

test("linearToDb 非法输入守卫统一返回 -Infinity", () => {
  assert.equal(linearToDb(NaN), -Infinity);
  assert.equal(linearToDb(-5), -Infinity);
  assert.equal(linearToDb(Infinity), -Infinity);
  assert.equal(linearToDb(-Infinity), -Infinity);
});

test("computeRms 处理直流与交流信号", () => {
  assert.equal(computeRms(new Float32Array([0.5, 0.5, 0.5, 0.5])), 0.5);
  assert.equal(computeRms(new Float32Array([1, -1, 1, -1])), 1);
  assert.equal(computeRms(new Float32Array([])), 0);
});

test("computePeak 返回最大绝对值", () => {
  // Float32 量化后 -0.9 读回为 0.8999999761581421，使用容差而非严格相等
  assert.ok(Math.abs(computePeak(new Float32Array([0.2, -0.9, 0.5])) - 0.9) < 1e-6);
});

test("downmixToMono 单通道原样返回，多通道等权平均", () => {
  const mono = new Float32Array([1, 2, 3]);
  assert.equal(downmixToMono({ numberOfChannels: 1, getChannelData: () => mono }), mono);
  const stereo = {
    numberOfChannels: 2,
    getChannelData: (i) => i === 0 ? new Float32Array([1, 1]) : new Float32Array([3, 3]),
  };
  assert.deepEqual(Array.from(downmixToMono(stereo)), [2, 2]);
});

test("estimateLufs = RMS dBFS + 校准常量（引用常量，标定改值不破坏测试）", () => {
  assert.equal(estimateLufs(1), linearToDb(1) + CALIB_OFFSET);
  // 差分锚点（对标定免疫）：RMS 扩大 10 倍对应 +20 dB，独立验证 20·log10 系数；CALIB_OFFSET 在差值中抵消
  assert.equal(estimateLufs(10) - estimateLufs(1), 20);
  assert.equal(TARGET_LUFS, -14);
});

test("applyGain 逐样本缩放且不改原数组", () => {
  const src = 0.1;
  const input = new Float32Array([src, -0.2]);
  const out = applyGain(input, 2);
  // Float32 存储量化，结果以容差比较
  assert.ok(Math.abs(out[0] - 0.2) < 1e-6);
  assert.ok(Math.abs(out[1] + 0.4) < 1e-6);
  // 原数组保持不变（同为 Float32 读回值，可严格相等）
  assert.equal(input[0], new Float32Array([src])[0]);
  assert.equal(input[1], new Float32Array([-0.2])[0]);
});

test("clampGainForPeak 超限钳制并给标志位", () => {
  const over = clampGainForPeak(1, 2);
  assert.ok(over.clamped);
  assert.ok(Math.abs(over.gain - PEAK_LIMIT) < 1e-12);
  const safe = clampGainForPeak(0.5, 1);
  assert.equal(safe.clamped, false);
  assert.equal(safe.gain, 1);
});

test("clampGainForPeak 静音（peak=0）不钳制，原样返回增益", () => {
  const silent = clampGainForPeak(0, 1e9);
  assert.equal(silent.clamped, false);
  assert.equal(silent.gain, 1e9);
});

test("手动增益边界常量", () => {
  assert.equal(MANUAL_GAIN_MIN_DB, -12);
  assert.equal(MANUAL_GAIN_MAX_DB, 12);
});
