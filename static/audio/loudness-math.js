/* 响度数学纯函数层：零 DOM、零 Web Audio 依赖，可在 Node 直接测试 */

export const TARGET_LUFS = -14;            // 自动模式目标（LUFS 近似）
export const CALIB_OFFSET = 0;             // 初始 0，Task 8 标定后单点替换
export const PEAK_LIMIT = 0.99;            // 削顶保护线性上限（约 -0.09 dBFS）
export const MANUAL_GAIN_MIN_DB = -12;
export const MANUAL_GAIN_MAX_DB = 12;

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
