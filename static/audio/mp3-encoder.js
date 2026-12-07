/* MP3 编码：按需动态注入自托管 lamejs（全局闭包），Float32 PCM → MP3 Blob */

/* lamejs 脚本加载超时（毫秒）：网络挂起时避免 encodeMp3 永久 await、UI 卡在「编码中」 */
const LOAD_TIMEOUT_MS = 30000;

/* MPEG-1 Layer III 每帧样本数，lamejs encodeBuffer 的分块单位（立体声两声道共用同一切片长度） */
const MP3_BLOCK_SIZE = 1152;

// 失败分支清空它仅影响「之后」的新调用；已持有旧 Promise 的等待者只会被 reject 一次，重复清空幂等无害
let loadPromise = null;

/* 动态加载同源 lamejs，缓存 Promise 防重复注入；成功后 window.lamejs.Mp3Encoder 可用。
   失败（onerror / onload 缺全局 / 超时）会清空 loadPromise，下次调用可重新注入，无需刷新整页 */
export function loadLamejs() {
  if (window.lamejs && typeof window.lamejs.Mp3Encoder === "function") {
    return Promise.resolve(window.lamejs);
  }
  if (!loadPromise) {
    loadPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "/static/vendor/lamejs.js";
      script.async = true;

      // 超时兜底：脚本既不 onload 也不 onerror 时，释放缓存并 reject，允许后续重试
      const timer = setTimeout(() => {
        loadPromise = null;
        reject(new Error("lamejs 加载超时"));
      }, LOAD_TIMEOUT_MS);

      script.onload = () => {
        clearTimeout(timer);
        if (window.lamejs && typeof window.lamejs.Mp3Encoder === "function") {
          // 成功路径保留 loadPromise 缓存，避免重复注入
          resolve(window.lamejs);
        } else {
          loadPromise = null;
          reject(new Error("lamejs 已加载但未找到 Mp3Encoder"));
        }
      };
      script.onerror = () => {
        clearTimeout(timer);
        loadPromise = null;
        reject(new Error("lamejs 脚本加载失败（/static/vendor/lamejs.js）"));
      };
      document.head.appendChild(script);
    });
  }
  return loadPromise;
}

/* Float32（-1..1）转 Int16，超界饱和钳制；NaN 显式归零（静音）。
   说明：若不显式处理，NaN 经 Int16Array 隐式转换同样得到 0，这里仅把语义写明并使其可被单测锁定 */
export function floatTo16(input) {
  const out = new Int16Array(input.length);
  for (let i = 0; i < input.length; i++) {
    let s = input[i];
    if (Number.isNaN(s)) {
      s = 0;
    } else {
      s = Math.max(-1, Math.min(1, s));
    }
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

/* 将 AudioBuffer 编码为 MP3 Blob；默认 128kbps，按 MP3_BLOCK_SIZE 分块。
   参数校验全部前置、且不触碰浏览器全局，便于在 node 单测中直接覆盖抛错路径 */
export async function encodeMp3(audioBuffer, kbps = 128) {
  const channels = audioBuffer.numberOfChannels;
  const sampleRate = audioBuffer.sampleRate;

  // Mp3Encoder 最多支持双声道，需在创建 encoder（及加载 lamejs）之前拦截
  if (!Number.isInteger(channels) || channels < 1 || channels > 2) {
    throw new Error("仅支持单声道或立体声音频");
  }
  if (!Number.isInteger(sampleRate) || sampleRate <= 0) {
    throw new Error(`无效的采样率：${sampleRate}`);
  }
  if (!Number.isInteger(kbps) || kbps <= 0) {
    throw new Error(`无效的 MP3 比特率：${kbps}`);
  }

  const lamejs = await loadLamejs();
  const encoder = new lamejs.Mp3Encoder(channels, sampleRate, kbps);

  const total = audioBuffer.getChannelData(0).length;
  const mp3Data = [];

  // 逐块把 Float32 切片转成 Int16，循环内只保留 block 大小的临时副本，
  // 不再为每个声道预建全长 Int16Array，把转换期内存峰值从 O(全长×声道) 降到 O(块×声道)
  for (let i = 0; i < total; i += MP3_BLOCK_SIZE) {
    const pcmBlocks = [];
    for (let c = 0; c < channels; c++) {
      pcmBlocks.push(floatTo16(audioBuffer.getChannelData(c).subarray(i, i + MP3_BLOCK_SIZE)));
    }
    const chunk = channels === 1
      ? encoder.encodeBuffer(pcmBlocks[0])
      : encoder.encodeBuffer(pcmBlocks[0], pcmBlocks[1]);
    if (chunk.length > 0) mp3Data.push(chunk);
  }
  const end = encoder.flush();
  if (end.length > 0) mp3Data.push(end);

  return new Blob(mp3Data, { type: "audio/mpeg" });
}
