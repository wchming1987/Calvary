import { test } from "node:test";
import assert from "node:assert/strict";
import {
  TARGET_LUFS, PEAK_LIMIT, CALIB_OFFSET, MANUAL_GAIN_MIN_DB, MANUAL_GAIN_MAX_DB,
  LIMITER_LOOKAHEAD_MS, LIMITER_ATTACK_MS, LIMITER_RELEASE_MS, MAX_TARGET_GAIN_DB,
  linearToDb, dbToLinear, computeRms, computePeak, downmixToMono,
  estimateLufs, applyGain, clampGainForPeak,
  msToSamples, smoothingAlpha,
  jointPeakSeries, lookaheadMax,
  buildLimiterEnvelope, maxGainReductionDb,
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

test("限幅器时间常量表与自动增益安全阀", () => {
  assert.equal(LIMITER_LOOKAHEAD_MS, 2);
  assert.equal(LIMITER_ATTACK_MS, 1);
  assert.equal(LIMITER_RELEASE_MS, 80);
  assert.equal(MAX_TARGET_GAIN_DB, 18);
  // 硬约束：attack 不得慢于 lookahead，否则峰值到来前来不及降增益
  assert.ok(LIMITER_ATTACK_MS <= LIMITER_LOOKAHEAD_MS);
});

test("msToSamples 按采样率换算且至少为 1", () => {
  assert.equal(msToSamples(2, 48000), 96);
  assert.equal(msToSamples(1, 48000), 48);
  assert.equal(msToSamples(80, 48000), 3840);
  assert.equal(msToSamples(2, 44100), 88);   // round(88.2)
  assert.equal(msToSamples(1, 44100), 44);   // round(44.1)
  assert.equal(msToSamples(80, 44100), 3528);
  assert.equal(msToSamples(0, 48000), 1);    // 下限保护
});

test("smoothingAlpha 落在 (0,1)，attack 系数小于 release 系数（下降更快）", () => {
  const attack = smoothingAlpha(LIMITER_ATTACK_MS, 48000);
  const release = smoothingAlpha(LIMITER_RELEASE_MS, 48000);
  assert.ok(attack > 0 && attack < 1);
  assert.ok(release > 0 && release < 1);
  assert.ok(attack < release);
  // 48kHz / 1ms 理论值 exp(-1/48)
  assert.ok(Math.abs(attack - Math.exp(-1 / 48)) < 1e-12);
});

test("jointPeakSeries 取跨通道逐样本最大绝对值，单声道即自身", () => {
  const mono = [new Float32Array([0.2, -0.9, 0.5])];
  // Float32 存储量化（如 0.9 读回为 0.8999999761581421），沿用本文件既有约定以容差比较
  const monoPeaks = Array.from(jointPeakSeries(mono));
  assert.equal(monoPeaks.length, 3);
  [0.2, 0.9, 0.5].forEach((v, i) => assert.ok(Math.abs(monoPeaks[i] - v) < 1e-6));

  const stereo = [
    new Float32Array([0.8, 0.1, -0.3]),
    new Float32Array([-0.8, 0.6, 0.2]),
  ];
  // 反相首样本：两通道绝对值都 0.8；第二样本取 0.6
  const stereoPeaks = Array.from(jointPeakSeries(stereo));
  assert.equal(stereoPeaks.length, 3);
  [0.8, 0.6, 0.3].forEach((v, i) => assert.ok(Math.abs(stereoPeaks[i] - v) < 1e-6));
});

test("lookaheadMax 输出前向窗口最大值，末尾窗口自然收缩", () => {
  const series = new Float32Array([1, 3, 2, 5, 4]);
  // window=2：M[i]=max(s[i],s[i+1])，末尾 i=4 只剩自身
  assert.deepEqual(Array.from(lookaheadMax(series, 2)), [3, 3, 5, 5, 4]);
});

test("lookaheadMax 窗口大于数组长度时末尾窗口自然收缩，不冻结全局最大值", () => {
  const series = new Float32Array([2, 7, 3]);
  // 契约 M[n]=max(s[n..min(n+w-1,N-1)])：w=10 → [max(2,7,3), max(7,3), 3]
  assert.deepEqual(Array.from(lookaheadMax(series, 10)), [7, 7, 3]);
});

test("buildLimiterEnvelope 硬保证：限幅后逐样本峰值不超过 ceiling", () => {
  const sr = 48000;
  // 峰值 2.0 的大幅超限信号（模拟已线性放大的贴顶素材）
  const peaks = new Float32Array(sr).fill(2.0);
  const env = buildLimiterEnvelope(peaks, { sampleRate: sr });
  for (let i = 0; i < peaks.length; i++) {
    // Float32 存储量化带来 ≤~7e-8 残差，沿用本文件 1e-6 容差；0.99+1e-6 仍远低于满刻度 1.0，绝不削顶
    assert.ok(env[i] * peaks[i] <= PEAK_LIMIT + 1e-6, `样本 ${i} 越界`);
    assert.ok(env[i] <= 1 + 1e-12); // 增益只降不升
  }
});

test("buildLimiterEnvelope 透明性：不超限信号包络恒为 1（零染色）", () => {
  const sr = 44100;
  const peaks = new Float32Array(2000).fill(0.1); // 远低于 0.99
  const env = buildLimiterEnvelope(peaks, { sampleRate: sr });
  for (let i = 0; i < env.length; i++) assert.ok(Math.abs(env[i] - 1) < 1e-6);
});

test("buildLimiterEnvelope 支持自定义 ceiling 且末尾窗口收缩不越界", () => {
  const sr = 48000;
  // 末尾放置一个突增峰值，验证前瞻窗口收缩后安全网仍钳住
  const peaks = new Float32Array(300).fill(0.2);
  peaks[299] = 1.5;
  const env = buildLimiterEnvelope(peaks, { sampleRate: sr, ceiling: 0.9 });
  for (let i = 0; i < peaks.length; i++) {
    assert.ok(env[i] * peaks[i] <= 0.9 + 1e-6); // Float32 量化容差
  }
});

test("buildLimiterEnvelope 全静音输入安全透传，削减量为 0", () => {
  const sr = 48000;
  const peaks = new Float32Array(1000);
  const env = buildLimiterEnvelope(peaks, { sampleRate: sr });
  for (let i = 0; i < env.length; i++) assert.equal(env[i], 1);
  assert.equal(maxGainReductionDb(env), 0);
});

test("maxGainReductionDb 反映包络最深削减，不触发为 0", () => {
  const noLimit = new Float32Array([1, 1, 1]);
  assert.equal(maxGainReductionDb(noLimit), 0);
  const limited = new Float32Array([1, 0.5, 1]); // 最深增益 0.5 -> -20log10(0.5)
  assert.ok(Math.abs(maxGainReductionDb(limited) - (-20 * Math.log10(0.5))) < 1e-9);
});

test("buildLimiterEnvelope 前瞻在峰值到来前提前降增益，恢复段单调回升且不超过 1", () => {
  const sr = 48000;
  const lookahead = msToSamples(LIMITER_LOOKAHEAD_MS, sr); // 96
  const peaks = new Float32Array(4000).fill(0.1);
  const spike = 2000;
  peaks[spike] = 2.0; // 中段孤立尖峰
  const env = buildLimiterEnvelope(peaks, { sampleRate: sr });

  // 尖峰进入前瞻窗口的首个位置 spike-lookahead+1：此处增益应已开始下降，区别于无前瞻的砖墙限幅
  const firstSee = spike - lookahead + 1;
  assert.ok(Math.abs(env[firstSee - 1] - 1) < 1e-6); // 尚未看到尖峰，保持透传
  assert.ok(env[firstSee] < 1);                       // 提前降增益
  // 尖峰处安全钳保证不越界
  assert.ok(env[spike] * peaks[spike] <= PEAK_LIMIT + 1e-6);
  // 尖峰之后恢复段单调非降且始终 ≤1
  for (let i = spike + 1; i < spike + 200; i++) {
    assert.ok(env[i] <= 1 + 1e-12);
    assert.ok(env[i + 1] >= env[i] - 1e-9);
  }
});
