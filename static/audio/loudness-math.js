/* 响度数学纯函数层：零 DOM、零 Web Audio 依赖，可在 Node 直接测试 */

export const TARGET_LUFS = -14;            // 自动模式目标（LUFS 近似）
export const CALIB_OFFSET = -0.74;         // 2026-12-06 基于 6 个 ffmpeg 合成信号标定（RMS→BS.1770 近似偏移），真实音乐可重测；详见 docs/development.md
export const PEAK_LIMIT = 0.99;            // 削顶保护线性上限（约 -0.09 dBFS）
export const MANUAL_GAIN_MIN_DB = -12;
export const MANUAL_GAIN_MAX_DB = 12;
export const LIMITER_LOOKAHEAD_MS = 2;    // 前瞻窗口：提前看到峰值的时长
export const LIMITER_ATTACK_MS = 1;       // 增益下降时间常数（须 ≤ lookahead，保证峰值前降到位）
export const LIMITER_RELEASE_MS = 80;     // 增益恢复时间常数，放慢以避免呼吸感
export const MAX_TARGET_GAIN_DB = 18;     // 自动模式目标增益安全阀，防极轻信号被过度放大

export function linearToDb(linear) {
  if (!Number.isFinite(linear) || linear <= 0) return -Infinity;
  return 20 * Math.log10(linear);
}

export function dbToLinear(db) {
  return Math.pow(10, db / 20);
}

export function computeRms(channelData) {
  let sum = 0;
  for (let i = 0; i < channelData.length; i++) {
    sum += channelData[i] * channelData[i];
  }
  return channelData.length ? Math.sqrt(sum / channelData.length) : 0;
}

export function computePeak(channelData) {
  let peak = 0;
  for (let i = 0; i < channelData.length; i++) {
    const v = Math.abs(channelData[i]);
    if (v > peak) peak = v;
  }
  return peak;
}

/**
 * 多通道降混为单声道。
 * 契约：单通道（numberOfChannels === 1）直接返回 getChannelData(0) 的原数组引用；
 * 多通道返回新建的 Float32Array，各通道等权平均。
 * 假设各通道等长（AudioBuffer 不变量），以首通道长度为准。
 */
export function downmixToMono(audioBuffer) {
  const channels = audioBuffer.numberOfChannels;
  const first = audioBuffer.getChannelData(0);
  if (channels === 1) return first;
  const mono = new Float32Array(first.length);
  for (let c = 0; c < channels; c++) {
    const data = audioBuffer.getChannelData(c);
    for (let i = 0; i < mono.length; i++) mono[i] += data[i] / channels;
  }
  return mono;
}

export function estimateLufs(rmsLinear) {
  return linearToDb(rmsLinear) + CALIB_OFFSET;
}

/**
 * 仅做线性逐样本缩放，不做限幅；输出幅度可能超过 ±1。
 * 调用方须先用 clampGainForPeak 按峰值钳制增益，避免削顶。
 */
export function applyGain(channelData, gainLinear) {
  const out = new Float32Array(channelData.length);
  for (let i = 0; i < channelData.length; i++) out[i] = channelData[i] * gainLinear;
  return out;
}

export function clampGainForPeak(peakLinear, gainLinear) {
  const maxGain = peakLinear > 0 ? PEAK_LIMIT / peakLinear : gainLinear;
  if (gainLinear <= maxGain) return { gain: gainLinear, clamped: false };
  return { gain: maxGain, clamped: true };
}

// 毫秒 -> 样本数，至少 1，避免零长度窗口
export function msToSamples(timeMs, sampleRate) {
  return Math.max(1, Math.round((timeMs / 1000) * sampleRate));
}

// 一阶低通平滑系数：时间常数越大 alpha 越接近 1、变化越慢
export function smoothingAlpha(timeMs, sampleRate) {
  const samples = (timeMs / 1000) * sampleRate;
  return Math.exp(-1 / samples);
}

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

/**
 * 前瞻限幅增益包络。
 * 前置条件：peakSeries 为有限、非负的联合峰值序列（由 jointPeakSeries 从解码 PCM 生成）。
 * 输入为「线性放大后」的联合峰值序列，输出与之一一对应的增益曲线 g[n]（0 < g[n] ≤ 1）。
 * 流程：前瞻窗口峰值 -> 瞬时所需增益 -> attack(下降)/release(恢复) 一阶平滑 -> 逐样本安全钳。
 * 安全钳 exact 是硬保证：无论平滑是否到位，当前样本增益都不得使输出越过 ceiling；
 * 数学上 g[n]*peak[n] ≤ ceiling，写入 Float32Array 后的量化残差 ≤1e-6（实测 ≤~7e-8），远低于满刻度 1.0，不削顶。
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
