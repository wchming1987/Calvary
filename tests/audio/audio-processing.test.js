import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeBuffer, planManual, planAuto } from "../../static/audio/audio-processing.js";
import { CALIB_OFFSET } from "../../static/audio/loudness-math.js";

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
  // 对标定免疫：estLufs = rmsDbfs + CALIB_OFFSET，Task 8 调整 CALIB_OFFSET 后仍成立
  assert.equal(a.estLufs, a.rmsDbfs + CALIB_OFFSET);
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

test("analyzeBuffer 立体声峰值取逐通道最大而非下混峰值，RMS 仍按下混", () => {
  // 下混后恒为 (1+0.5)/2=0.75；若误用下混峰值会得到 0.75，逐通道最大应为 1.0
  const buf = fakeBuffer([
    new Float32Array([1, -1, 1, -1]),
    new Float32Array([0.5, -0.5, 0.5, -0.5]),
  ]);
  const a = analyzeBuffer(buf);
  assert.ok(Math.abs(a.peakLinear - 1.0) < 1e-9);
  assert.ok(Math.abs(a.peakDbfs - (20 * Math.log10(1.0))) < 1e-9);
  // 响度口径不变：RMS/LUFS 仍基于等权下混（恒定 0.75）
  assert.ok(Math.abs(a.rmsLinear - 0.75) < 1e-9);
});

test("analyzeBuffer 反相信号下混为零但逐通道峰值有效，planAuto 收敛为有限增益", () => {
  // 等幅反相：下混恒为 0（旧口径 peakLinear=0，钳制失效会放出 Infinity 增益）
  const buf = fakeBuffer([
    new Float32Array([0.8, 0.8, 0.8, 0.8]),
    new Float32Array([-0.8, -0.8, -0.8, -0.8]),
  ]);
  const a = analyzeBuffer(buf);
  // Float32 量化：0.8 读回为 0.800000011920929，按项目约定用 1e-6 容差
  assert.ok(Math.abs(a.peakLinear - 0.8) < 1e-6);
  const plan = planAuto(a);
  // 下混 RMS=0 → estLufs=-Infinity，非有限增益防御先回退 0dB；
  // 关键契约：增益必须有限（旧实现为 Infinity）且放大后不突破削顶上限
  assert.ok(Number.isFinite(plan.gainLinear));
  assert.ok(plan.gainLinear * 0.8 <= 0.99 + 1e-12);
});

test("planAuto 全静音输入（非有限 wantedDb）回退 0dB，增益 1 不改变信号", () => {
  const plan = planAuto({ estLufs: -Infinity, peakLinear: 0 });
  assert.equal(plan.targetLufs, -14);
  assert.equal(plan.gainLinear, 1);
  assert.equal(plan.gainDb, 0);
  assert.equal(plan.clamped, false);
});
