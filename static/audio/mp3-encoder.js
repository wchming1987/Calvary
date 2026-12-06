/* MP3 编码：按需动态注入自托管 lamejs（全局闭包），Float32 PCM → MP3 Blob */

/* lamejs 脚本加载超时（毫秒）：网络挂起时避免 encodeMp3 永久 await、UI 卡在「编码中」 */
const LOAD_TIMEOUT_MS = 30000;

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

/* Float32（-1..1）转 Int16，超界饱和钳制 */
export function floatTo16(input) {
  const out = new Int16Array(input.length);
  for (let i = 0; i < input.length; i++) {
    const s = Math.max(-1, Math.min(1, input[i]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

/* 将 AudioBuffer 编码为 MP3 Blob；默认 128kbps，blockSize=1152（MPEG-1 每帧样本） */
export async function encodeMp3(audioBuffer, kbps = 128) {
  const channels = audioBuffer.numberOfChannels;
  // Mp3Encoder 最多支持双声道，需在创建 encoder 之前拦截
  if (channels > 2) {
    throw new Error("仅支持单声道或立体声音频");
  }

  const lamejs = await loadLamejs();
  const sampleRate = audioBuffer.sampleRate;
  const encoder = new lamejs.Mp3Encoder(channels, sampleRate, kbps);

  const pcm16 = [];
  for (let c = 0; c < channels; c++) {
    pcm16.push(floatTo16(audioBuffer.getChannelData(c)));
  }

  const blockSize = 1152;
  const total = pcm16[0].length;
  const mp3Data = [];

  for (let i = 0; i < total; i += blockSize) {
    let chunk;
    if (channels === 1) {
      chunk = encoder.encodeBuffer(pcm16[0].subarray(i, i + blockSize));
    } else {
      chunk = encoder.encodeBuffer(
        pcm16[0].subarray(i, i + blockSize),
        pcm16[1].subarray(i, i + blockSize)
      );
    }
    if (chunk.length > 0) mp3Data.push(chunk);
  }
  const end = encoder.flush();
  if (end.length > 0) mp3Data.push(end);

  return new Blob(mp3Data, { type: "audio/mpeg" });
}
