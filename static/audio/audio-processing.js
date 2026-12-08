/* 音频处理编排：解码、分析、增益方案、PCM 处理与试听 */
import {
  TARGET_LUFS, PEAK_LIMIT, MANUAL_GAIN_MIN_DB, MAX_TARGET_GAIN_DB,
  applyGain, computePeak, computeRms, dbToLinear, downmixToMono,
  estimateLufs, linearToDb,
  jointPeakSeries, buildLimiterEnvelope, maxGainReductionDb,
} from "./loudness-math.js";

// 供 UI 层做「是否会触发限幅」的定性预估，复用同一 ceiling，避免魔法数字
export { PEAK_LIMIT };

let sharedCtx = null;
function audioContext() {
  if (!sharedCtx) {
    const Ctor = window.AudioContext || window.webkitAudioContext;
    sharedCtx = new Ctor();
  }
  return sharedCtx;
}

// Safari/iOS 新建的 AudioContext 在用户手势兑现前常处于 suspended，
// 解码与播放前主动 resume；已是 running 或环境无 resume 方法时直接返回，避免无谓的 Promise
async function ensureRunningContext() {
  const ctx = audioContext();
  if (ctx.state === "suspended" && typeof ctx.resume === "function") {
    await ctx.resume();
  }
  return ctx;
}

// 内部统一解码入口：确保上下文 running 后解码 ArrayBuffer，供网络与本地两条路径复用
async function decodeArrayBuffer(arrayBuffer) {
  const ctx = await ensureRunningContext();
  return ctx.decodeAudioData(arrayBuffer);
}

export async function fetchAndDecode(url, { signal } = {}) {
  const resp = await fetch(url, { signal });
  if (!resp.ok) throw new Error(`源站响应异常（HTTP ${resp.status}）`);
  return decodeArrayBuffer(await resp.arrayBuffer());
}

// 读取本机 File 并在浏览器内解码；本地读取非网络请求，不接收 signal，过期由调用方代际令牌丢弃
export async function decodeAudioFile(file) {
  const arrayBuffer = await file.arrayBuffer();
  return decodeArrayBuffer(arrayBuffer);
}

export function analyzeBuffer(audioBuffer) {
  // 响度口径不变：RMS/LUFS 基于等权下混的单声道
  const mono = downmixToMono(audioBuffer);
  const rmsLinear = computeRms(mono);
  // 削顶保护口径：processBuffer 逐通道加增益，峰值必须取各通道 computePeak 的最大值，
  // 不能用下混峰值（立体声/反相下混会低估真实单通道峰值，导致钳制过松而削顶）
  let peakLinear = 0;
  for (let c = 0; c < audioBuffer.numberOfChannels; c++) {
    const channelPeak = computePeak(audioBuffer.getChannelData(c));
    if (channelPeak > peakLinear) peakLinear = channelPeak;
  }
  return {
    rmsLinear,
    peakLinear,
    rmsDbfs: linearToDb(rmsLinear),
    peakDbfs: linearToDb(peakLinear),
    estLufs: estimateLufs(rmsLinear),
  };
}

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
