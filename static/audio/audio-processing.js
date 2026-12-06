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

export async function fetchAndDecode(url) {
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`源站响应异常（HTTP ${resp.status}）`);
  const arrayBuffer = await resp.arrayBuffer();
  return audioContext().decodeAudioData(arrayBuffer);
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

export function previewWithGain(audioBuffer, gainLinear) {
  const ctx = audioContext();
  const source = ctx.createBufferSource();
  source.buffer = audioBuffer;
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
