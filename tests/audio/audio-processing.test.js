import { test } from "node:test";
import assert from "node:assert/strict";
import {
  analyzeBuffer, decodeAudioFile, fetchAndDecode, planManual, planAuto,
  processBuffer, previewBuffer,
} from "../../static/audio/audio-processing.js";
import { CALIB_OFFSET, PEAK_LIMIT } from "../../static/audio/loudness-math.js";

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

test("planManual 直接返回目标增益，不再做峰值钳制、无 clamped 字段", () => {
  const analysis = analyzeBuffer(fakeBuffer([new Float32Array([1, -1])]));
  const plan = planManual(analysis, 6);
  assert.equal(plan.gainDb, 6);
  assert.ok(Math.abs(plan.gainLinear - Math.pow(10, 6 / 20)) < 1e-12);
  assert.equal("clamped" in plan, false);
});

test("planAuto 按目标响度求增益，受 +18dB 安全阀与 -12dB 下限约束", () => {
  // estLufs=-20 -> 期望 +6dB，未触安全阀
  const normal = planAuto({ estLufs: -20, peakLinear: 0.5 });
  assert.equal(normal.targetLufs, -14);
  assert.ok(Math.abs(normal.gainDb - 6) < 1e-9);
  assert.equal("clamped" in normal, false);

  // estLufs=-60 -> 期望 +46dB，被 +18dB 封顶
  const capped = planAuto({ estLufs: -60, peakLinear: 0.01 });
  assert.equal(capped.gainDb, 18);

  // estLufs=10 -> 期望 -24dB，被 -12dB 下限托底
  assert.equal(planAuto({ estLufs: 10, peakLinear: 1 }).gainDb, -12);
});

test("planAuto 全静音（非有限 wantedDb）回退 0dB，增益 1", () => {
  const plan = planAuto({ estLufs: -Infinity, peakLinear: 0 });
  assert.equal(plan.targetLufs, -14);
  assert.equal(plan.gainLinear, 1);
  assert.equal(plan.gainDb, 0);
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
  const buf = fakeBuffer([
    new Float32Array([0.8, 0.8, 0.8, 0.8]),
    new Float32Array([-0.8, -0.8, -0.8, -0.8]),
  ]);
  const a = analyzeBuffer(buf);
  assert.ok(Math.abs(a.peakLinear - 0.8) < 1e-6);
  const plan = planAuto(a);
  assert.ok(Number.isFinite(plan.gainLinear));
});

/* ---------- AudioContext 生命周期（resume 守卫 / onended / abort） ---------- */

class FakeAudioContext {
  constructor(initialState) {
    this.state = initialState;
    this.resumeCalls = 0;
    this.destination = {};
    this.lastSource = null;
    this.decoded = null;
  }
  resume() {
    this.resumeCalls += 1;
    this.state = "running";
    return Promise.resolve();
  }
  createBuffer(numberOfChannels, length) {
    const channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
    return {
      numberOfChannels,
      length,
      sampleRate: 44100,
      getChannelData: (i) => channels[i],
      copyToChannel: (data, i) => channels[i].set(data),
    };
  }
  decodeAudioData() {
    return Promise.resolve(this.decoded);
  }
  createGain() {
    return { gain: { value: 0 }, connect() {} };
  }
  createBufferSource() {
    const source = {
      buffer: null,
      onended: null,
      connect() {},
      start() {},
      stop() { if (this.onended) this.onended(); },
    };
    this.lastSource = source;
    return source;
  }
}

// 模块内 sharedCtx 是单例，本文件内复用同一个 fake 上下文
let fakeCtx;
function ensureFakeCtx(initialState = "running") {
  if (!fakeCtx) {
    fakeCtx = new FakeAudioContext(initialState);
    globalThis.window = { AudioContext: function () { return fakeCtx; } };
  }
  return fakeCtx;
}

test("fetchAndDecode 透传 signal，成功响应后走 decodeAudioData", async () => {
  const ctx = ensureFakeCtx();
  const decoded = fakeBuffer([new Float32Array([0.3])]);
  ctx.decoded = decoded;
  const fetchCalls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    fetchCalls.push({ url, signal: init && init.signal });
    return { ok: true, arrayBuffer: async () => new ArrayBuffer(8) };
  };
  try {
    const controller = new AbortController();
    const result = await fetchAndDecode("https://example.test/a.mp3", { signal: controller.signal });
    assert.equal(result, decoded);
    assert.equal(fetchCalls[0].url, "https://example.test/a.mp3");
    assert.equal(fetchCalls[0].signal, controller.signal);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("fetchAndDecode 在 signal 已 abort 时抛 AbortError 且不进入解码", async () => {
  const ctx = ensureFakeCtx();
  let decodeCalls = 0;
  const originalDecode = ctx.decodeAudioData.bind(ctx);
  ctx.decodeAudioData = (...args) => {
    decodeCalls += 1;
    return originalDecode(...args);
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (init && init.signal && init.signal.aborted) {
      const err = new Error("The operation was aborted");
      err.name = "AbortError";
      throw err;
    }
    return { ok: true, arrayBuffer: async () => new ArrayBuffer(8) };
  };
  try {
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
      () => fetchAndDecode("https://example.test/a.mp3", { signal: controller.signal }),
      (err) => err.name === "AbortError"
    );
    assert.equal(decodeCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("decodeAudioFile 读取本地 File 的 arrayBuffer 并交给 decodeAudioData 解码", async () => {
  const ctx = ensureFakeCtx();
  const decoded = fakeBuffer([new Float32Array([0.7, -0.7])]);
  ctx.decoded = decoded;

  let decodeArg = null;
  const originalDecode = ctx.decodeAudioData.bind(ctx);
  ctx.decodeAudioData = (arg) => {
    decodeArg = arg;
    return originalDecode();
  };

  const sentBuffer = new ArrayBuffer(16);
  const fakeFile = { arrayBuffer: async () => sentBuffer };
  try {
    const result = await decodeAudioFile(fakeFile);
    assert.equal(result, decoded);          // 返回解码产物
    assert.equal(decodeArg, sentBuffer);    // arrayBuffer 的结果被送入解码
  } finally {
    ctx.decodeAudioData = originalDecode;
  }
});

test("processBuffer 两段式限幅：返回 {buffer, maxReductionDb} 且峰值硬受控", () => {
  const ctx = ensureFakeCtx();
  // 峰值 0.8（约 -1.94dBFS），请求 +12dB 后必然越界，需限幅压回 ceiling(-2 dBFS，≈0.7943)
  const buf = fakeBuffer([new Float32Array(4410).fill(0.8)]);
  const gain = Math.pow(10, 12 / 20);
  const { buffer, maxReductionDb } = processBuffer(buf, gain);

  assert.equal(buffer.numberOfChannels, 1);
  assert.equal(buffer.length, 4410);
  assert.equal(buffer.sampleRate, 44100);
  let peak = 0;
  for (const v of buffer.getChannelData(0)) peak = Math.max(peak, Math.abs(v));
  assert.ok(peak <= PEAK_LIMIT + 1e-6); // Float32 输出量化容差，仍远低于满刻度 1.0 不削顶
  assert.ok(maxReductionDb > 0); // 确实触发了限幅
});

test("processBuffer 透明性：增益 1 且不超限时削减量为 0，输出等同纯放大", () => {
  ensureFakeCtx();
  const src = new Float32Array([0.1, -0.2, 0.05, -0.3]);
  const buf = fakeBuffer([src]);
  const { buffer, maxReductionDb } = processBuffer(buf, 1);
  assert.equal(maxReductionDb, 0);
  const out = buffer.getChannelData(0);
  for (let i = 0; i < src.length; i++) assert.ok(Math.abs(out[i] - src[i]) < 1e-6);
});

test("processBuffer 立体声共用一条包络，左右施加相同增益（保像）", () => {
  ensureFakeCtx();
  const left = new Float32Array(2000).fill(0.8);
  const right = new Float32Array(2000).fill(-0.8);
  const buf = fakeBuffer([left, right]);
  const { buffer } = processBuffer(buf, Math.pow(10, 12 / 20));
  const l = buffer.getChannelData(0);
  const r = buffer.getChannelData(1);
  for (let i = 0; i < l.length; i++) {
    // 反相但等幅：比值恒为 -1，证明两通道乘的是同一个 envelope[i]
    assert.ok(Math.abs(l[i] / r[i] + 1) < 1e-6);
    assert.ok(Math.abs(l[i]) <= PEAK_LIMIT + 1e-6);
  }
});

test("previewBuffer 在 suspended 上下文先 resume，running 后不重复 resume", async () => {
  const ctx = ensureFakeCtx("suspended");
  ctx.state = "suspended";
  ctx.resumeCalls = 0;
  const buf = fakeBuffer([new Float32Array([0.1, 0.2])]);

  await previewBuffer(buf);
  assert.equal(ctx.resumeCalls, 1);
  assert.equal(ctx.state, "running");

  await previewBuffer(buf);
  assert.equal(ctx.resumeCalls, 1);
});

test("previewBuffer 直接播放传入 buffer（无 GainNode），onended 与重复 stop 行为正确", async () => {
  const ctx = ensureFakeCtx();
  let endedCount = 0;
  const buf = fakeBuffer([new Float32Array(4)]);
  const handle = await previewBuffer(buf, () => { endedCount += 1; });
  assert.equal(typeof ctx.lastSource.onended, "function");
  assert.equal(ctx.lastSource.buffer, buf); // 烘焙好增益的 buffer 直接挂到 source
  handle.stop();
  assert.equal(endedCount, 1);
  assert.doesNotThrow(() => handle.stop());
});
