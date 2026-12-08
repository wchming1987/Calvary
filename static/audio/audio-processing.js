/* 音频处理编排：解码、分析、增益方案、PCM 处理与试听 */
import {
  TARGET_LUFS,
  applyGain, clampGainForPeak, computePeak, computeRms,
  dbToLinear, downmixToMono, estimateLufs, linearToDb,
} from "./loudness-math.js";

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

export function planManual(analysis, gainDb) {
  const raw = dbToLinear(gainDb);
  const { gain, clamped } = clampGainForPeak(analysis.peakLinear, raw);
  return { gainDb: linearToDb(gain), gainLinear: gain, clamped };
}

export function planAuto(analysis) {
  let wantedDb = TARGET_LUFS - analysis.estLufs;
  // 全静音等输入会使 estLufs=-Infinity、wantedDb 非有限；回退 0dB（增益 1，不改变信号），
  // 避免 dbToLinear(Infinity)=Infinity 且峰值为 0 时钳制不生效而放出无限增益
  if (!Number.isFinite(wantedDb)) wantedDb = 0;
  const raw = dbToLinear(wantedDb);
  const { gain, clamped } = clampGainForPeak(analysis.peakLinear, raw);
  return { targetLufs: TARGET_LUFS, gainDb: linearToDb(gain), gainLinear: gain, clamped };
}

export function processBuffer(audioBuffer, gainLinear) {
  const ctx = audioContext();
  const out = ctx.createBuffer(
    audioBuffer.numberOfChannels, audioBuffer.length, audioBuffer.sampleRate
  );
  for (let c = 0; c < audioBuffer.numberOfChannels; c++) {
    out.copyToChannel(applyGain(audioBuffer.getChannelData(c), gainLinear), c);
  }
  return out;
}

// onEnded 在自然播放结束与手动 stop() 时都会触发，调用方需做幂等判断
export async function previewWithGain(audioBuffer, gainLinear, onEnded) {
  const ctx = await ensureRunningContext();
  const source = ctx.createBufferSource();
  source.buffer = audioBuffer;
  if (typeof onEnded === "function") source.onended = onEnded;
  const gainNode = ctx.createGain();
  gainNode.gain.value = gainLinear;
  source.connect(gainNode);
  gainNode.connect(ctx.destination);
  source.start();
  return {
    stop() {
      try { source.stop(); } catch { /* 已停止 */ }
    },
  };
}
