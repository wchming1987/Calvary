import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeBuffer, planManual, planAuto } from "../../static/audio/audio-processing.js";

function fakeBuffer(channels) {
  return {
    numberOfChannels: channels.length,
    length: channels[0].length,
    sampleRate: 44100,
    getChannelData: (i) => channels[i],
  };
}

test("analyzeBuffer 输出完整分析结果", () => {
  const buf = fakeBuffer([new Float32Array([0.5, -0.5, 0.5, -0.5])]);
  const a = analyzeBuffer(buf);
  assert.ok(Math.abs(a.rmsLinear - 0.5) < 1e-9);
  assert.ok(Math.abs(a.peakLinear - 0.5) < 1e-9);
  assert.ok(Math.abs(a.rmsDbfs - (20 * Math.log10(0.5))) < 1e-9);
  // 当前 CALIB_OFFSET=0，estLufs 与 rmsDbfs 为同一计算，严格相等
  assert.equal(a.estLufs, a.rmsDbfs);
  assert.ok("peakDbfs" in a);
  // 分析结果只含度量字段，不应透传 AudioBuffer 的 length
  assert.equal("length" in a, false);
});

test("planManual 衰减不钳制、放大超限钳制", () => {
  const analysis = analyzeBuffer(fakeBuffer([new Float32Array([1, -1])]));
  const attenuated = planManual(analysis, -6);
  assert.equal(attenuated.clamped, false);
  const boosted = planManual(analysis, 6);
  assert.equal(boosted.clamped, true);
  assert.ok(boosted.gainLinear <= 0.99 + 1e-12);
});

test("planAuto 增益方向与削顶钳制", () => {
  // 峰值 0.5：+6dB（线性约 1.995）后峰值约 0.998 > 0.99，必触发钳制
  const clampedAnalysis = { estLufs: -20, peakLinear: 0.5 };
  const clampedPlan = planAuto(clampedAnalysis);
  assert.equal(clampedPlan.targetLufs, -14);
  assert.equal(clampedPlan.clamped, true);
  assert.ok(clampedPlan.gainLinear * 0.5 <= 0.99 + 1e-12);

  // 低峰值 0.1：放大后峰值约 0.1995 < 0.99，不钳制，增益换算为 +6dB
  const safeAnalysis = { estLufs: -20, peakLinear: 0.1 };
  const safePlan = planAuto(safeAnalysis);
  assert.equal(safePlan.clamped, false);
  assert.ok(Math.abs(safePlan.gainDb - 6) < 1e-9);
});
