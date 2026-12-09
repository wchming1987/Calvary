# 前瞻峰值限幅器（Lookahead Limiter）实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在纯函数层新增前瞻峰值限幅器，让峰值贴顶的音频在目标增益放大后仍能获得可闻响度提升，同时硬保证编码前采样峰值 ≤ ceiling（-2 dBFS，≈0.7943），并使导出 MP3 的解码重建峰值 < 1.0、不削顶。

> **⚠️ 2026-12-09 修订（ceiling 两轮标定，优先阅读）：** Task 1–8 已按 ceiling = 0.99 执行完毕；Task 8 端到端实测发现 **MP3 编解码重建过冲**（深度限幅信号解码峰值 1.075~1.116，超过满刻度）。首轮按「方案一」把 ceiling 从 0.99 下调至 -1 dBFS，但 Task 10 真实链路扫描复测发现：带陡峭瞬态的音乐型信号在 -1 dBFS（重建 1.0365）乃至 -1.5 dBFS（1.0044）仍越过满刻度，**终值标定为 -2 dBFS（`PEAK_LIMIT_DB = -2` → `PEAK_LIMIT = dbToLinear(-2) ≈ 0.7943`），是纯正弦与音乐型两类信号重建峰值都 ≤0.99 的唯一安全档**（完整扫描矩阵见 spec 4.2）。本计划历史 Task 1–9 的文字与脚本保留为执行记录，**常量改造、测试更新与双层峰值标定统一由文末 `Task 10` 承接**；凡历史任务中出现的字面 `0.99` / `≤ 0.99 + 1e-6` 断言，一律以 Task 10 的 -2 dBFS 新口径为准。配套 spec 第 4.2、9.3、11 节已同步勘误。

**Architecture:** 两段式处理——先按目标增益线性放大（`applyGain`），再以「联合峰值 → 前瞻滑动窗口最大值 → attack/release 一阶平滑包络 → 逐样本安全钳」生成单一增益曲线压回 ceiling。所有 DSP 为零 DOM、零 Web Audio 依赖的纯函数，可在 Node 直接 TDD；试听与导出共用同一份限幅后 buffer（WYSIWYG）。

**Tech Stack:** 原生 ES Module、`node:test` + `node:assert/strict`、Float32Array、现有 FakeAudioContext 测试基建；无构建工具、无新依赖。

**配套 spec：** `docs/superpowers/specs/2026-12-08-lookahead-limiter-design.md`

**基线（开工前必须全绿）：** 前端 `node --test tests/audio/` = 30 通过；后端 `.venv/bin/python -m pytest -q` = 20 通过；Node v26（`MODULE_TYPELESS_PACKAGE_JSON` 警告为正常现象）。

**冻结范围：** 仅允许修改 `static/audio/loudness-math.js`、`static/audio/audio-processing.js`、`static/app.js`、`static/index.html`、`tests/audio/loudness-math.test.js`、`tests/audio/audio-processing.test.js` 六个文件。严禁触碰 `app.py`、`fly.toml`、CSP、依赖清单、`static/vendor/`、`static/audio/mp3-encoder.js`、`static/styles.css`。

---

## 文件结构与职责

| 文件 | 职责 | 本计划动作 |
| --- | --- | --- |
| `static/audio/loudness-math.js` | 响度数学纯函数 | 新增 4 常量 + 5 限幅纯函数；Task 5 移除 `clampGainForPeak` |
| `static/audio/audio-processing.js` | 解码/分析/方案/处理编排 | plan 去钳制、`processBuffer` 两段式改返回结构、`previewWithGain`→`previewBuffer`、re-export `PEAK_LIMIT` |
| `static/app.js` | UI 集成 | processed 缓存、WYSIWYG 试听、定性/量化提示、bump `ASSET_VERSION` |
| `static/index.html` | 静态引用 | 两处 `?v=` bump 至 `20261208-2`（DOM 不变） |
| `tests/audio/loudness-math.test.js` | 纯函数测试 | 新增限幅系列；Task 5 删除两个 `clampGainForPeak` 旧测 |
| `tests/audio/audio-processing.test.js` | 编排测试 | 迁移 plan/preview 测试，新增 `processBuffer` 测试 |

**统一命名（后续任务必须逐字一致）：**
- 常量：`LIMITER_LOOKAHEAD_MS`、`LIMITER_ATTACK_MS`、`LIMITER_RELEASE_MS`、`MAX_TARGET_GAIN_DB`
- 纯函数：`msToSamples`、`smoothingAlpha`、`jointPeakSeries`、`lookaheadMax`、`buildLimiterEnvelope`、`maxGainReductionDb`
- `processBuffer` 返回 `{ buffer, maxReductionDb }`；新试听函数 `previewBuffer(audioBuffer, onEnded)`

---

## Task 1: 限幅常量与时间换算纯函数

**Files:**
- Modify: `static/audio/loudness-math.js`
- Test: `tests/audio/loudness-math.test.js`

- [ ] **Step 1: 写失败测试**

在 `tests/audio/loudness-math.test.js` 顶部 import 块中，把常量与函数导入补充为（保留现有全部导入，仅新增）：

```js
import {
  TARGET_LUFS, PEAK_LIMIT, CALIB_OFFSET, MANUAL_GAIN_MIN_DB, MANUAL_GAIN_MAX_DB,
  LIMITER_LOOKAHEAD_MS, LIMITER_ATTACK_MS, LIMITER_RELEASE_MS, MAX_TARGET_GAIN_DB,
  linearToDb, dbToLinear, computeRms, computePeak, downmixToMono,
  estimateLufs, applyGain, clampGainForPeak,
  msToSamples, smoothingAlpha,
} from "../../static/audio/loudness-math.js";
```

在文件末尾追加：

```js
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
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test tests/audio/loudness-math.test.js`
Expected: FAIL，报 `does not provide an export named 'msToSamples'`（ESM 链接期缺导出，性质等同未实现）。

- [ ] **Step 3: 最小实现**

在 `static/audio/loudness-math.js` 的常量区（`MANUAL_GAIN_MAX_DB` 下方）新增：

```js
export const LIMITER_LOOKAHEAD_MS = 2;    // 前瞻窗口：提前看到峰值的时长
export const LIMITER_ATTACK_MS = 1;       // 增益下降时间常数（须 ≤ lookahead，保证峰值前降到位）
export const LIMITER_RELEASE_MS = 80;     // 增益恢复时间常数，放慢以避免呼吸感
export const MAX_TARGET_GAIN_DB = 18;     // 自动模式目标增益安全阀，防极轻信号被过度放大
```

在文件末尾新增两个换算纯函数：

```js
// 毫秒 -> 样本数，至少 1，避免零长度窗口
export function msToSamples(timeMs, sampleRate) {
  return Math.max(1, Math.round((timeMs / 1000) * sampleRate));
}

// 一阶低通平滑系数：时间常数越大 alpha 越接近 1、变化越慢
export function smoothingAlpha(timeMs, sampleRate) {
  const samples = (timeMs / 1000) * sampleRate;
  return Math.exp(-1 / samples);
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `node --test tests/audio/loudness-math.test.js`
Expected: PASS（新增 3 例通过，既有用例不受影响）。

- [ ] **Step 5: 语法检查并提交**

Run: `node --check static/audio/loudness-math.js`
Expected: 无输出（退出码 0）。

```bash
git add static/audio/loudness-math.js tests/audio/loudness-math.test.js
git commit -m "feat(audio): 新增限幅器时间常数与毫秒/采样率换算纯函数"
```

---

## Task 2: 联合峰值序列与前瞻滑动窗口最大值

**Files:**
- Modify: `static/audio/loudness-math.js`
- Test: `tests/audio/loudness-math.test.js`

- [ ] **Step 1: 写失败测试**

在 import 块的 `msToSamples, smoothingAlpha,` 后追加 `jointPeakSeries, lookaheadMax,`，并在文件末尾追加：

```js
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
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test tests/audio/loudness-math.test.js`
Expected: FAIL，缺 `jointPeakSeries` / `lookaheadMax` 导出。

- [ ] **Step 3: 最小实现**

在 `static/audio/loudness-math.js` 末尾追加：

```js
/**
 * 跨通道联合峰值序列：P[n] = max(|ch0[n]|, |ch1[n]|, …)。
 * 立体声据此只生成一条增益曲线，避免左右独立限幅造成声像漂移；单声道即该通道绝对值。
 */
export function jointPeakSeries(channelDatas) {
  const length = channelDatas[0].length;
  const peaks = new Float32Array(length);
  for (let n = 0; n < length; n++) {
    let p = 0;
    for (let c = 0; c < channelDatas.length; c++) {
      const v = Math.abs(channelDatas[c][n]);
      if (v > p) p = v;
    }
    peaks[n] = p;
  }
  return peaks;
}

/**
 * 前向滑动窗口最大值 M[n] = max(series[n … min(n+window-1, N-1)])。
 * 单调双端队列实现 O(N)：队首始终是当前窗口最大值的索引；窗口在数组末尾自动收缩，不越界、不补零。
 */
export function lookaheadMax(series, windowSamples) {
  const n = series.length;
  const out = new Float32Array(n);
  const win = Math.min(Math.max(1, windowSamples), n);
  const deque = [];

  // 初始窗口 [0, win-1] 建队
  for (let i = 0; i < win; i++) {
    while (deque.length && series[deque[deque.length - 1]] <= series[i]) deque.pop();
    deque.push(i);
  }
  for (let i = 0; i < n; i++) {
    out[i] = series[deque[0]];
    // 窗口从 [i, i+win-1] 滑到 [i+1, i+win]：移出左边界、纳入新右边界
    if (deque[0] === i) deque.shift();
    const add = i + win;
    if (add < n) {
      while (deque.length && series[deque[deque.length - 1]] <= series[add]) deque.pop();
      deque.push(add);
    }
  }
  return out;
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `node --test tests/audio/loudness-math.test.js`
Expected: PASS（新增 3 例通过）。

- [ ] **Step 5: 语法检查并提交**

Run: `node --check static/audio/loudness-math.js`

```bash
git add static/audio/loudness-math.js tests/audio/loudness-math.test.js
git commit -m "feat(audio): 新增联合峰值序列与 O(N) 前瞻滑动窗口最大值"
```

---

## Task 3: 限幅增益包络与最大削减量（含硬保证/透明性/立体声测试）

**Files:**
- Modify: `static/audio/loudness-math.js`
- Test: `tests/audio/loudness-math.test.js`

- [ ] **Step 1: 写失败测试**

在 import 块追加 `buildLimiterEnvelope, maxGainReductionDb`，并在文件末尾追加：

```js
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
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test tests/audio/loudness-math.test.js`
Expected: FAIL，缺 `buildLimiterEnvelope` / `maxGainReductionDb` 导出。

- [ ] **Step 3: 最小实现**

在 `static/audio/loudness-math.js` 末尾追加：

```js
/**
 * 前瞻限幅增益包络。
 * 输入为「线性放大后」的联合峰值序列，输出与之一一对应的增益曲线 g[n]（0 < g[n] ≤ 1）。
 * 流程：前瞻窗口峰值 -> 瞬时所需增益 -> attack(下降)/release(恢复) 一阶平滑 -> 逐样本安全钳。
 * 安全钳 exact 是硬保证：无论平滑是否到位，当前样本增益都不得使输出越过 ceiling，
 * 因此本函数对任意输入都满足 g[n]*peak[n] ≤ ceiling。
 */
export function buildLimiterEnvelope(peakSeries, { sampleRate, ceiling = PEAK_LIMIT }) {
  const n = peakSeries.length;
  const lookahead = msToSamples(LIMITER_LOOKAHEAD_MS, sampleRate);
  const attackAlpha = smoothingAlpha(LIMITER_ATTACK_MS, sampleRate);
  const releaseAlpha = smoothingAlpha(LIMITER_RELEASE_MS, sampleRate);
  const future = lookaheadMax(peakSeries, lookahead);

  const envelope = new Float32Array(n);
  let gain = 1;
  for (let i = 0; i < n; i++) {
    const need = future[i] > ceiling ? ceiling / future[i] : 1;
    // 需要压得更低用 attack（快），需要回升用 release（慢）
    const alpha = need < gain ? attackAlpha : releaseAlpha;
    gain = need + (gain - need) * alpha;
    // 硬安全网：当前样本的精确上限，兜住一阶平滑的渐近残差
    const exact = peakSeries[i] > ceiling ? ceiling / peakSeries[i] : 1;
    envelope[i] = Math.min(gain, exact);
  }
  return envelope;
}

// 包络最深削减分贝：minGain=1（未触发）时结果为 0
export function maxGainReductionDb(envelope) {
  let minGain = 1;
  for (let i = 0; i < envelope.length; i++) {
    if (envelope[i] < minGain) minGain = envelope[i];
  }
  return minGain < 1 ? -linearToDb(minGain) : 0;
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `node --test tests/audio/loudness-math.test.js`
Expected: PASS（新增 5 例通过；此时 `clampGainForPeak` 仍保留，旧测仍绿）。

- [ ] **Step 5: 语法检查并提交**

Run: `node --check static/audio/loudness-math.js`

```bash
git add static/audio/loudness-math.js tests/audio/loudness-math.test.js
git commit -m "feat(audio): 新增前瞻限幅增益包络与最大削减量，硬保证峰值不越界"
```

---

## Task 4: 改造 audio-processing 编排（plan 去钳制 / 两段式 processBuffer / previewBuffer）

**Files:**
- Modify: `static/audio/audio-processing.js`
- Test: `tests/audio/audio-processing.test.js`

- [ ] **Step 1: 改写失败测试（plan 契约 + processBuffer + previewBuffer）**

把 `tests/audio/audio-processing.test.js` 顶部 import 改为：

```js
import {
  analyzeBuffer, decodeAudioFile, fetchAndDecode, planManual, planAuto,
  processBuffer, previewBuffer,
} from "../../static/audio/audio-processing.js";
import { CALIB_OFFSET, PEAK_LIMIT } from "../../static/audio/loudness-math.js";
```

删除旧的 `test("planManual 衰减不钳制、放大超限钳制", …)` 与 `test("planAuto 增益方向与削顶钳制", …)` 两个用例，替换为：

```js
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
});

test("planAuto 全静音（非有限 wantedDb）回退 0dB，增益 1", () => {
  const plan = planAuto({ estLufs: -Infinity, peakLinear: 0 });
  assert.equal(plan.targetLufs, -14);
  assert.equal(plan.gainLinear, 1);
  assert.equal(plan.gainDb, 0);
});
```

把旧的反相用例中对 `clamped` 的隐含依赖保留为有限增益断言（该用例主体不变，仅确认仍成立）：

```js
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
```

在文件末尾（`decodeAudioFile` 用例之后）追加 processBuffer 与 previewBuffer 测试：

```js
test("processBuffer 两段式限幅：返回 {buffer, maxReductionDb} 且峰值硬受控", () => {
  const ctx = ensureFakeCtx();
  // 峰值 0.8（约 -1.94dBFS），请求 +12dB 后必然越界，需限幅压回 0.99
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
```

说明：`previewBuffer` 直接把传入 buffer 赋给 `BufferSource.buffer`，不再创建 GainNode；FakeAudioContext 的 `createBufferSource` 已支持该契约，`createGain` 在新路径中不再被调用（保留桩不影响其它测试）。

- [ ] **Step 2: 运行测试确认失败**

Run: `node --test tests/audio/audio-processing.test.js`
Expected: FAIL，缺 `processBuffer` / `previewBuffer` 导出，且 plan 用例因 `clamped` 契约变化失败。

- [ ] **Step 3: 实现 audio-processing 改造**

将 `static/audio/audio-processing.js` 顶部 import 改为：

```js
import {
  TARGET_LUFS, PEAK_LIMIT, MANUAL_GAIN_MIN_DB, MAX_TARGET_GAIN_DB,
  applyGain, computePeak, computeRms, dbToLinear, downmixToMono,
  estimateLufs, linearToDb,
  jointPeakSeries, buildLimiterEnvelope, maxGainReductionDb,
} from "./loudness-math.js";

// 供 UI 层做「是否会触发限幅」的定性预估，复用同一 ceiling，避免魔法数字
export { PEAK_LIMIT };
```

把 `planManual`、`planAuto` 整体替换为：

```js
// 手动模式：滑杆已把增益约束在 ±12dB，这里只做单位换算，峰值受控交给限幅器
export function planManual(analysis, gainDb) {
  return { gainDb, gainLinear: dbToLinear(gainDb) };
}

// 自动模式：向目标响度求增益，静音回退 0dB，并以安全阀上下限封顶，不再按峰值提前钳死
export function planAuto(analysis) {
  let wantedDb = TARGET_LUFS - analysis.estLufs;
  if (!Number.isFinite(wantedDb)) wantedDb = 0;
  wantedDb = Math.min(MAX_TARGET_GAIN_DB, Math.max(MANUAL_GAIN_MIN_DB, wantedDb));
  const gainLinear = dbToLinear(wantedDb);
  return { targetLufs: TARGET_LUFS, gainDb: wantedDb, gainLinear };
}
```

把 `processBuffer` 整体替换为两段式实现：

```js
// 两段式：先线性放大，再用联合峰值限幅包络压回 ceiling，返回处理结果与最大削减量
export function processBuffer(audioBuffer, targetGainLinear) {
  const ctx = audioContext();
  const channels = audioBuffer.numberOfChannels;
  const length = audioBuffer.length;
  const sampleRate = audioBuffer.sampleRate;

  const amplified = [];
  for (let c = 0; c < channels; c++) {
    amplified.push(applyGain(audioBuffer.getChannelData(c), targetGainLinear));
  }

  const peakSeries = jointPeakSeries(amplified);
  const envelope = buildLimiterEnvelope(peakSeries, { sampleRate });
  const maxReductionDb = maxGainReductionDb(envelope);

  const out = ctx.createBuffer(channels, length, sampleRate);
  for (let c = 0; c < channels; c++) {
    const src = amplified[c];
    const limited = new Float32Array(length);
    for (let i = 0; i < length; i++) limited[i] = src[i] * envelope[i];
    out.copyToChannel(limited, c);
  }
  return { buffer: out, maxReductionDb };
}
```

把 `previewWithGain` 整体替换为 `previewBuffer`（播放已限幅 buffer，WYSIWYG）：

```js
// 直接播放处理后的 AudioBuffer（增益已烘焙进样本），保证试听与导出结果一致。
// onEnded 在自然播放结束与手动 stop() 时都会触发，调用方需做幂等判断
export async function previewBuffer(audioBuffer, onEnded) {
  const ctx = await ensureRunningContext();
  const source = ctx.createBufferSource();
  source.buffer = audioBuffer;
  if (typeof onEnded === "function") source.onended = onEnded;
  source.connect(ctx.destination);
  source.start();
  return {
    stop() {
      try { source.stop(); } catch { /* 已停止 */ }
    },
  };
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `node --test tests/audio/audio-processing.test.js`
Expected: PASS（analyze/fetch/decode 既有用例不受影响，plan/processBuffer/previewBuffer 新契约全绿）。

- [ ] **Step 5: 语法检查并提交**

Run: `node --check static/audio/audio-processing.js`

```bash
git add static/audio/audio-processing.js tests/audio/audio-processing.test.js
git commit -m "feat(audio): plan 改输出目标增益，processBuffer 两段式限幅，试听改 WYSIWYG"
```

---

## Task 5: 移除被取代的 clampGainForPeak（死代码清理）

**Files:**
- Modify: `static/audio/loudness-math.js`
- Test: `tests/audio/loudness-math.test.js`

前置条件：Task 4 后 `clampGainForPeak` 已无任何生产引用（仅剩自身定义与两个专属测试）。

- [ ] **Step 1: 确认零生产引用**

Run: `grep -rn "clampGainForPeak" static/`
Expected: 仅 `static/audio/loudness-math.js` 中的定义一处（audio-processing.js 已不再导入）。

- [ ] **Step 2: 删除测试中的旧用例与导入**

在 `tests/audio/loudness-math.test.js` 中删除 import 里的 `clampGainForPeak` 标识符，并删除这两个用例：`test("clampGainForPeak 超限钳制并给标志位", …)` 与 `test("clampGainForPeak 静音（peak=0）不钳制，原样返回增益", …)`。其「峰值受控」语义已由 Task 3 的硬保证用例与 Task 4 的 processBuffer 用例接管。

- [ ] **Step 3: 删除生产函数并修正陈旧注释**

在 `static/audio/loudness-math.js` 中删除整个 `clampGainForPeak` 函数及其上方 JSDoc 注释。保留 `PEAK_LIMIT`（现作为限幅 ceiling）。

同时把 `applyGain` 上方 JSDoc 中过时的一句（原文本为「调用方须先用 clampGainForPeak 按峰值钳制增益，避免削顶。」）改写为两段式事实：

```js
/**
 * 仅做线性逐样本缩放，不做限幅；输出幅度可能超过 ±1。
 * 削顶由后续 buildLimiterEnvelope 生成的限幅包络统一保证（见 audio-processing.processBuffer 两段式管线）。
 */
export function applyGain(channelData, gainLinear) {
```

- [ ] **Step 4: 全量前端测试转绿且无残留引用**

Run: `node --test tests/audio/`
Expected: 全部 PASS，无 `clampGainForPeak` 相关失败。

Run: `grep -rn "clampGainForPeak" static/ tests/ || echo "无残留引用"`
Expected: 输出「无残留引用」。

- [ ] **Step 5: 语法检查并提交**

Run: `node --check static/audio/loudness-math.js`

```bash
git add static/audio/loudness-math.js tests/audio/loudness-math.test.js
git commit -m "refactor(audio): 移除被限幅器取代的 clampGainForPeak 及其专属测试"
```

---

## Task 6: app.js 集成（processed 缓存 / WYSIWYG 试听 / 量化提示 / 版本号）

**Files:**
- Modify: `static/app.js`
- Modify: `static/index.html`

- [ ] **Step 1: bump 静态资源版本号**

`static/app.js` 第 6 行：

```js
const ASSET_VERSION = "20261208-2";
```

`static/index.html` 第 7 行与第 127 行的两处 `?v=20261208-1` 全部改为 `?v=20261208-2`（styles.css 与 app.js 各一处）。

- [ ] **Step 2: refreshPlan 改为定性预估，并使 processed 缓存失效**

把 `refreshPlan` 整体替换为：

```js
  function refreshPlan() {
    if (!loudCtx) return;
    const { processing, analysis, mode } = loudCtx;
    if (mode === "auto") {
      loudCtx.plan = processing.planAuto(analysis);
      loudSliderWrap.hidden = true;
      loudTarget.textContent = `目标 -14 / 增益 ${loudCtx.plan.gainDb.toFixed(1)} dB`;
    } else {
      loudCtx.plan = processing.planManual(analysis, Number(loudGain.value));
      loudSliderWrap.hidden = false;
      loudGainVal.textContent = `${Number(loudGain.value).toFixed(1)} dB`;
      loudTarget.textContent = `增益 ${loudCtx.plan.gainDb.toFixed(1)} dB`;
    }
    // 方案一变，旧的限幅处理结果即失效，试听/导出时按需重算
    loudCtx.processed = null;
    // 定性预估：目标增益后峰值必然越过 ceiling，则限幅器一定会介入
    if (loudCtx.plan.gainLinear * analysis.peakLinear > processing.PEAK_LIMIT) {
      loudWarn.hidden = false;
      loudWarn.textContent = "该音频峰值贴顶，超出部分将由限幅器自动压制以防爆音";
    } else {
      loudWarn.hidden = true;
    }
  }
```

- [ ] **Step 3: 新增 processed 缓存与量化提示辅助函数**

在 `stopPreview` 函数下方新增：

```js
  // 按当前方案惰性计算限幅结果并缓存；模式/滑杆变化会在 refreshPlan 中清空缓存
  function computeIfNeeded(ctx) {
    if (!ctx.processed) {
      ctx.processed = ctx.processing.processBuffer(ctx.buffer, ctx.plan.gainLinear);
    }
    return ctx.processed;
  }

  // 处理后用真实削减量把定性提示升级为量化提示；未触发则隐藏
  function reflectLimiterWarning(processed) {
    if (processed && processed.maxReductionDb > 0.1) {
      loudWarn.hidden = false;
      loudWarn.textContent = `限幅器已介入，峰值增益削减 ${processed.maxReductionDb.toFixed(1)} dB 以防爆音`;
    } else {
      loudWarn.hidden = true;
    }
  }
```

同时把 `mountLoudness` 中构造 `loudCtx` 的一行补上 `processed: null` 初始字段：

```js
    loudCtx = { item, processing, encoder, buffer, analysis, mode: "manual", plan: null, processed: null, previewHandle: null };
```

- [ ] **Step 4: 试听回调改为 WYSIWYG**

把 `loudPreviewBtn.addEventListener("click", …)` 整体替换为：

```js
  loudPreviewBtn.addEventListener("click", async () => {
    if (!loudCtx) return;
    if (loudCtx.previewHandle) { stopPreview(); return; }
    const token = loudReqSeq;
    try {
      const processed = computeIfNeeded(loudCtx);
      reflectLimiterWarning(processed);
      const handle = await loudCtx.processing.previewBuffer(
        processed.buffer,
        // 自然播完与手动 stop() 都会触发 onended：仅当它仍是当前 handle 时才复位
        () => {
          if (loudCtx && loudCtx.previewHandle === handle) {
            loudCtx.previewHandle = null;
            loudPreviewBtn.textContent = "试听";
          }
        }
      );
      // await 期间弹窗可能被关闭或会话被取代：停掉无人接管的播放源并放弃登记
      if (token !== loudReqSeq || !loudCtx || loudCtx.previewHandle) {
        handle.stop();
        return;
      }
      loudCtx.previewHandle = handle;
      loudPreviewBtn.textContent = "停止试听";
    } catch (err) {
      if (token === loudReqSeq) window.alert(`试听启动失败：${err.message}`);
    }
  });
```

- [ ] **Step 5: 导出回调消费同一份 processed**

把 `loudExportBtn.addEventListener("click", …)` 内 `try` 块中的处理与编码部分替换为：

```js
      stopPreview();
      const processed = computeIfNeeded(ctx);
      reflectLimiterWarning(processed);
      const blob = await ctx.encoder.encodeMp3(processed.buffer);
```

（该回调顶部 `const ctx = loudCtx; if (!ctx) return;`、超长确认、按钮禁用/恢复、ObjectURL 下载与 `safeLoudName` 命名逻辑均保持不变。）

- [ ] **Step 6: 语法检查与版本号核对**

Run: `node --check static/app.js`
Expected: 退出码 0。

Run: `grep -n "20261208" static/app.js static/index.html`
Expected: 仅出现 `20261208-2`，无 `20261208-1` 或更早版本号残留。

- [ ] **Step 7: 提交**

```bash
git add static/app.js static/index.html
git commit -m "feat(audio): 接入限幅处理缓存与 WYSIWYG 试听，量化提示削减量，bump 版本号至 20261208-2"
```

---

## Task 7: 全量回归与改动范围核对

**Files:** 无新增修改（只读校验）

- [ ] **Step 1: 四个前端模块语法检查**

Run: `node --check static/app.js && node --check static/audio/loudness-math.js && node --check static/audio/audio-processing.js && node --check static/audio/mp3-encoder.js`
Expected: 全部退出码 0、无输出。

- [ ] **Step 2: 前端 node 测试全量**

Run: `node --test tests/audio/`
Expected: 全部 PASS（用例数较基线 30 例增加，0 失败）。记录实际通过数。

- [ ] **Step 3: 后端 pytest 回归（应零影响）**

Run: `.venv/bin/python -m pytest -q`
Expected: `20 passed`。

- [ ] **Step 4: 改动范围核对**

Run: `git diff --name-only origin/main...HEAD`
Expected: 仅出现六个冻结文件加两份 spec/plan 文档；`app.py`、`fly.toml`、`requirements.txt`、`static/vendor/`、`static/audio/mp3-encoder.js`、`static/styles.css` 不得出现。

Run: `grep -rn "clampGainForPeak\|previewWithGain" static/ tests/ || echo "旧符号已清零"`
Expected: 输出「旧符号已清零」。

---

## Task 8: Playwright 端到端客观取证

**Files:** 无新增修改（只读验证，临时文件放 /tmp，结束清理）

- [ ] **Step 1: 启动本地服务并准备高峰值 WAV**

后台启动：`.venv/bin/python -m flask --app app run --port 8013`（必须 `run_in_background: true`，记录 command_id，结束 StopCommand）。

生成峰值约 −2 dBFS 的单声道正弦 WAV（幅度 0.7943，0.5 秒，44.1kHz）到 `/tmp/limiter-loud.wav`；另生成低峰值 WAV（幅度 0.1）到 `/tmp/limiter-quiet.wav`。

- [ ] **Step 2: 打开页面并上传高峰值 WAV**

经 about:blank + 整数 IP 拼接跳转（规避主机名脱敏）：先 `playwright_navigate` 到 `about:blank`，再 `playwright_evaluate` 执行 `location.href = 'http://' + 2130706433 + ':8013/'`。用 `playwright_upload_file` 对 `#audio-file-input` 上传 `/tmp/limiter-loud.wav`，单次 evaluate 轮询确认弹窗打开并记录 `#loud-peak` 读数（应接近 −2 dBFS）。

- [ ] **Step 3: 手动 +12dB 并捕获导出 MP3**

evaluate 把 `#loud-gain` 设为 12 并 dispatch `input` 事件；monkeypatch `URL.createObjectURL` 捕获导出 Blob 到 `window.__cap`；点击 `#loud-export`，单次 evaluate 轮询等 `window.__cap`，断言 type 为 `audio/mpeg`、首两字节为 `fffb`，base64 回落盘 `/tmp/limiter-loud-out.mp3`。

- [ ] **Step 4: ffprobe + 客观响度量化**

Run: `ffprobe -v error -show_entries format=bit_rate:stream=codec_name,channels,sample_rate -of default=noprint_wrappers=1 /tmp/limiter-loud-out.mp3`
Expected: `codec_name=mp3`、`channels=1`、`bit_rate=128000`。

把源 WAV 与导出 MP3 统一解码为单声道 32-bit 浮点裸 PCM，再用 Node 计算 RMS 与峰值：

```bash
ffmpeg -y -i /tmp/limiter-loud.wav -ac 1 -f f32le /tmp/src.pcm
ffmpeg -y -i /tmp/limiter-loud-out.mp3 -ac 1 -f f32le /tmp/out.pcm
node -e '
const fs=require("fs");
function stats(p){const a=new Float32Array(fs.readFileSync(p).buffer);let ss=0,peak=0;
 for(const v of a){ss+=v*v;if(Math.abs(v)>peak)peak=Math.abs(v);}
 const rms=Math.sqrt(ss/a.length);return {rms,peak,rmsDb:20*Math.log10(rms),peakDb:20*Math.log10(peak)};}
const s=stats("/tmp/src.pcm"),o=stats("/tmp/out.pcm");
console.log("源 ",s);console.log("导出",o);
console.log("RMS 提升(dB):",(o.rmsDb-s.rmsDb).toFixed(2));
if(!(o.peak<=0.99+1e-6))throw new Error("峰值越界");
if(!(o.rmsDb>s.rmsDb+1))throw new Error("响度未获得可闻提升");
'
```
Expected: 打印的 `RMS 提升(dB)` 明显为正（贴顶素材在旧方案下天花板仅 +1.91dB，新方案应高于此），脚本无异常退出即同时证明「响度提升 + 峰值 ≤0.99」。随后读取界面 `#loud-warn` 出现量化文案「限幅器已介入，峰值增益削减 … dB」。

> **⚠️ 勘误（2026-12-09）：** 上面 `if(!(o.peak<=0.99+1e-6))` 是 ceiling=0.99 时的旧断言。Task 8 实测该工况下 MP3 解码重建峰值达 1.116（过冲 +1.04dB），证明「编码后峰值 ≤0.99」不成立。ceiling 下调后的**双层断言新版脚本见文末 Task 10 Step 5**，本步脚本仅作历史记录保留，不再作为通过标准。

- [ ] **Step 5: 低峰值透明性回归**

上传 `/tmp/limiter-quiet.wav`，增益设为 +6dB（不触发限幅）后导出，断言 `#loud-warn` 隐藏、处理削减量为 0，证明低峰值素材零染色。

- [ ] **Step 6: 控制台与收尾**

`playwright_console_logs`：零 JS 异常、零 CSP 违规（Permissions-Policy browsing-topics 弃用警告可忽略）。`playwright_close`；StopCommand 停服务；`rm -f /tmp/limiter-loud.wav /tmp/limiter-quiet.wav /tmp/limiter-loud-out.mp3`。

---

## Task 9: 推送、Fly 部署与线上三项独立取证

**Files:** 无新增修改

- [ ] **Step 1: 仓库与敏感物核对**

Run: `git status --short`
Expected: 工作区干净，无 `.env`、令牌、`__pycache__` 等未跟踪敏感物。

- [ ] **Step 2: 推送并三方哈希校验**

```bash
git push origin main
bash .trae/skills/git-commit-push/scripts/verify-push.sh main
```
Expected: 本地 HEAD = 本地 origin = 远端实时引用，输出「✅ 三方一致」。

- [ ] **Step 3: 后台部署**

Run: `make fly-deploy`（`run_in_background: true`，等待完成通知）。
已知平台现象：depot builder 偶发 443 读超时为瞬时故障、直接重试；结尾 `8.8.8.8:53` UDP DNS 超时警告无害；机器 `STATE=stopped` + `CHECKS 1 warning` 为 auto-stop 正常表现。

- [ ] **Step 4: 线上取证①——版本与镜像**

Run: `fly status --app calvary`
Expected: VERSION 较当前递增，镜像 ID 与部署输出一致。

- [ ] **Step 5: 线上取证②——健康检查**

Run: `curl -fsS --max-time 60 https://calvary.fly.dev/api/health`
Expected: `{"status":"ok","success":true}`，HTTP 200。

- [ ] **Step 6: 线上取证③——资源 200 + 版本号 + SHA-256 逐字节**

对 `/`、`/static/styles.css?v=20261208-2`、`/static/app.js?v=20261208-2`、`/static/audio/loudness-math.js?v=20261208-2`、`/static/audio/audio-processing.js?v=20261208-2`、`/static/audio/mp3-encoder.js?v=20261208-2` 断言 HTTP 200；下载改动文件用 `shasum -a 256` 与本地 HEAD 比对全部 MATCH；grep 线上 index.html 仅含 `v=20261208-2`、无旧号残留。三项取证齐全才宣告成功。

---

## Task 10: ceiling 两轮标定至 -2 dBFS 与 MP3 重建过冲实测（2026-12-09 新增）

**背景：** Task 8 实测确认限幅器能硬保证编码前采样峰值，但深度限幅的陡峭增益边沿经 MP3 有损编解码会产生重建过冲，ceiling=0.99 时成品解码峰值 1.075~1.116、越过满刻度。首轮把 ceiling 下调到 -1 dBFS，但 Task 10 真实链路扫描复测证明该余量对陡峭瞬态信号仍不足（音乐型 -1 dBFS 重建 1.0365、-1.5 dBFS 重建 1.0044，均越满刻度），**终值按 spec 4.2 预授权的 0.5 dB 步进回退协议标定为 -2 dBFS（线性 ≈0.7943），是纯正弦与音乐型两类信号重建峰值都 ≤0.99 的唯一安全档**。实测分两个 commit 落地：`fbc4cc0`（先到 -1 dBFS）→ `91f2bc5`（按扫描结果改到 -2 dBFS），未 amend、未 force。详见 spec 4.2 节扫描矩阵。

**Files:** `static/audio/loudness-math.js`、`tests/audio/loudness-math.test.js`、`tests/audio/audio-processing.test.js`（注释）。`audio-processing.js`、`app.js` 因仅按名引用 `PEAK_LIMIT`、无需改动；`index.html` 与 `ASSET_VERSION` **保持 `20261208-2` 不 bump**（该版本尚未发布，origin/main 仍在 `20261208-1`，本次改动随 -2 首次发布，无老用户缓存命中问题）。冻结范围与禁改清单同首页。

- [ ] **Step 1: 改常量为 -2 dBFS 具名常量（TDD 红）**

在 `static/audio/loudness-math.js` 顶部，把现有 `export const PEAK_LIMIT = 0.99;` 替换为由分贝常量推导（`dbToLinear` 已在同文件定义，注意常量声明需位于 `dbToLinear` 之后或确认函数提升——`function` 声明可提升，常量初始化时调用安全）：

```js
// 限幅天花板：-2 dBFS，按真实链路 MP3 重建过冲实测标定（见 spec 4.2）
export const PEAK_LIMIT_DB = -2;                      // 天花板分贝值，标定可调
export const PEAK_LIMIT = dbToLinear(PEAK_LIMIT_DB);  // 线性 ≈ 0.7943
```

`buildLimiterEnvelope(peakSeries, { sampleRate, ceiling = PEAK_LIMIT })` 的默认参数保持引用 `PEAK_LIMIT`，值自动跟随，无需改签名。

- [ ] **Step 2: 确认下游引用零改动**

`audio-processing.js`（import 并 re-export `PEAK_LIMIT`）、`app.js`（`processing.PEAK_LIMIT` 定性预估）均按常量名引用，改值后行为自动跟随，本步只读核对、不产生 diff。确认无任何文件残留字面 `0.99` 作为 ceiling（实测数据表/历史注释除外）。

- [ ] **Step 3: 更新测试（转绿 + 新增标定用例）**

1. 在 `tests/audio/loudness-math.test.js` 新增 ceiling 标定用例，锁定数值本身：

```js
test("ceiling 标定：PEAK_LIMIT_DB=-2 且 PEAK_LIMIT=dbToLinear(-2)≈0.7943", () => {
  assert.equal(PEAK_LIMIT_DB, -2);
  assert.ok(Math.abs(PEAK_LIMIT - dbToLinear(-2)) < 1e-6);
  assert.ok(Math.abs(PEAK_LIMIT - 0.7943282347242815) < 1e-6);
});
```

2. 既有硬保证断言（`loudness-math.test.js`、`audio-processing.test.js` 中所有 `<= PEAK_LIMIT + 1e-6`）因常量引用自动跟随，逐一运行确认仍成立；
3. 同步把测试注释里的字面 `0.99`（如「压回 0.99」「远低于 0.99」「0.99+1e-6」）改写为 `ceiling(-2 dBFS)` / `PEAK_LIMIT` 口径，注释不得再出现把 ceiling 当作 0.99 的描述。

- [ ] **Step 4: 全量单测回归**

Run: `node --test tests/audio/`
Expected: 全绿，用例数由 43 增至 **44**（新增 1 个 ceiling 标定），0 失败。
Run: `.venv/bin/python -m pytest -q`
Expected: 20 passed（后端零改动，确认无连带影响）。

- [ ] **Step 5: 真实链路 E2E 双层峰值标定（不接受纸面带过）**

复用 Task 8 的工况与 `/tmp/limiter-loud.wav`（峰值 0.7943）、flask + Playwright 环境，手动 +12 dB 导出。

① **编码前**（浏览器内，Playwright evaluate 对 `processBuffer` 返回 buffer 测量，IIFE 包裹、不用顶层 await）：断言 `max(|sample|) <= PEAK_LIMIT + 1e-6`（≈0.7943）。

② **编码后**：导出 MP3 转 f32le 后用 Node 测量，断言改为双层：

```bash
ffmpeg -y -i /tmp/limiter-loud-out.mp3 -ac 1 -f f32le /tmp/out.pcm
node -e '
const fs=require("fs");
const a=new Float32Array(fs.readFileSync("/tmp/out.pcm").buffer);
let ss=0,peak=0;for(const v of a){ss+=v*v;if(Math.abs(v)>peak)peak=Math.abs(v);}
const rms=Math.sqrt(ss/a.length);
console.log("MP3 重建峰值:",peak.toFixed(4),"峰值dB:",(20*Math.log10(peak)).toFixed(2),"RMS dB:",(20*Math.log10(rms)).toFixed(2));
if(!(peak<1.0))throw new Error("重建峰值越过满刻度，需继续下调 ceiling");
if(!(peak<=0.99))console.warn("重建峰值<1.0 但未达 ≤0.99 目标，评估是否再降 0.5dB");
'
```

Expected: 编码前 ≤0.7943+1e-6；编码后重建峰值**严格 <1.0、目标 ≤0.99**；RMS 较源仍有可闻提升（> +1 dB）。

**实测结果（已执行，两工况 × 三档 ceiling 扫描，均 +12 dB，完整矩阵见 spec 4.2）：**

| 信号 | ceiling | MP3 重建峰值 | <1.0 | ≤0.99 | RMS 提升 |
| --- | --- | --- | --- | --- | --- |
| 音乐型（峰值因子 15 dB） | -1.0 dBFS | 1.0365 | ❌ | ❌ | +7.19 dB |
| 音乐型 | -1.5 dBFS | 1.0044 | ❌ | ❌ | +7.09 dB |
| 音乐型 | **-2.0 dBFS** | **0.9137** | ✅ | ✅ | **+6.95 dB** |
| 纯正弦（零峰值因子） | -1.0 dBFS | 0.8693 | ✅ | ✅ | +0.33 dB |
| 纯正弦 | -1.5 dBFS | 0.9910 | ✅ | ❌ | -0.15 dB |
| 纯正弦 | **-2.0 dBFS** | **0.8336** | ✅ | ✅ | -0.66 dB |

**回退标定（已按此协议执行完毕）：** 首轮 -1 dBFS 在音乐型上重建 1.0365 ≥1.0，按 spec 4.2 把 `PEAK_LIMIT_DB` 以 0.5 dB 步进下调（-1.5→线性 0.8414；-2→线性 0.7943），同步改 Step 3 标定用例期望值并重跑 Step 1–5。-1.5 dBFS 在音乐型（1.0044）与纯正弦（0.9910）上仍不达标，**继续降到 -2 dBFS 后两类信号重建峰值都 ≤0.99（最坏 0.9137），标定收敛**。最终 dB 值（-2）、线性值（0.7943282347242815）与各档实测过冲量已回写 spec 4.2 数据表与本表。纯正弦 RMS 不升反降是零峰值因子贴顶信号的物理极限（RMS=峰值/√2），非限幅器缺陷；真实音乐型素材 RMS +6.95 dB，响度目标充分达成。

- [ ] **Step 6: 精确暂存与原子提交（不 push）**

`git status --short` 核对仅授权文件有 diff；`git add static/audio/loudness-math.js tests/audio/loudness-math.test.js tests/audio/audio-processing.test.js`（Step 2 已确认下游零改动，不 add 它们），确认无 `.env`/令牌/`__pycache__` 混入后原子提交。实际落地两个 commit（禁 amend/force）：`fbc4cc0`「ceiling 下调至 -1dBFS 并新增标定测试」（首版），扫描发现不足后新建 `91f2bc5`「ceiling 按 MP3 重建过冲实测标定至 -2dBFS，两工况重建峰值均受控」（终值）。**不 push、不切分支、不用 -A**，推送与部署仍归 Task 9。
