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
  const mono = downmixToMono(audioBuffer);
  const rmsLinear = computeRms(mono);
  const peakLinear = computePeak(mono);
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
  const wantedDb = TARGET_LUFS - analysis.estLufs;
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
