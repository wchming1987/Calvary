/* MP3 编码：按需动态注入自托管 lamejs（全局闭包），Float32 PCM → MP3 Blob */

let loadPromise = null;

/* 动态加载同源 lamejs，缓存 Promise 防重复注入；成功后 window.lamejs.Mp3Encoder 可用 */
export function loadLamejs() {
  if (window.lamejs && typeof window.lamejs.Mp3Encoder === "function") {
    return Promise.resolve(window.lamejs);
  }
  if (!loadPromise) {
    loadPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "/static/vendor/lamejs.js";
      script.async = true;
      script.onload = () => {
        if (window.lamejs && typeof window.lamejs.Mp3Encoder === "function") {
          resolve(window.lamejs);
        } else {
          reject(new Error("lamejs 已加载但未找到 Mp3Encoder"));
        }
      };
      script.onerror = () => reject(new Error("lamejs 脚本加载失败（/static/vendor/lamejs.js）"));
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
